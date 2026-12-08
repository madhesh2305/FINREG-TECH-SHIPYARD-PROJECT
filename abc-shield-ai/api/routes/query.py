"""Regulatory intelligence query endpoint for Task 11 and Week 5."""

from fastapi import APIRouter, Depends, HTTPException, status
import uuid
import logging

from api.models.query import QueryRequest
from api.dependencies import get_grounded_generator, get_human_review_store
from rag.generation.grounded_generator import GroundedGenerator
from rag.generation.llm_interface import LLMConfigurationError, LLMUnavailableError
from rag.output.structured_response import StructuredAIResponse
from rag.pipeline.human_review_store import HumanReviewPersistenceError, HumanReviewStore

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1", tags=["Regulatory Intelligence"])


@router.post(
    "/query",
    response_model=StructuredAIResponse,
    status_code=status.HTTP_200_OK,
    summary="Query regulatory compliance knowledge base",
    description=(
        "Executes grounded regulatory RAG across the candidate/approved corpus. "
        "Returns a complete StructuredAIResponse including grounded answer, citations, "
        "audit provenance, evidence gaps, documented conflict/overlap findings, and operational metadata. "
        "Supports backend integration context: project_id, requirement_ids, and context dictionary."
    ),
    responses={
        200: {
            "description": "Successful execution of the RAG pipeline. Note that evidence gaps (OUT_OF_SCOPE, INSUFFICIENT_EVIDENCE, UNAPPROVED_EVIDENCE) return HTTP 200 with appropriate ResponseStatus.",
            "model": StructuredAIResponse,
        },
        422: {"description": "Validation error (e.g. empty, whitespace-only, or oversized query)"},
        500: {"description": "Internal server error during pipeline execution"},
    },
)
@router.post(
    "/rag/analyze",
    response_model=StructuredAIResponse,
    status_code=status.HTTP_200_OK,
    summary="Analyze regulatory compliance via RAG (Builder & Backend Integration)",
    description=(
        "Direct RAG analysis endpoint utilized by the Frontend Builder and Main Backend Gateway. "
        "Evaluates regulatory questions against the knowledge base, returning grounded evidence, "
        "citations, provenance, conflict detection, and human-review classification."
    ),
    responses={
        200: {
            "description": "Successful execution of the RAG analysis pipeline.",
            "model": StructuredAIResponse,
        },
        422: {"description": "Validation error (e.g. empty, whitespace-only, or oversized query)"},
        500: {"description": "Internal server error during pipeline execution"},
    },
)
@router.post(
    "/analyze",
    response_model=StructuredAIResponse,
    status_code=status.HTTP_200_OK,
    summary="Analyze regulatory compliance via RAG (Alias)",
    description="Alias endpoint for regulatory intelligence analysis.",
    responses={
        200: {
            "description": "Successful execution of the RAG analysis pipeline.",
            "model": StructuredAIResponse,
        },
        422: {"description": "Validation error (e.g. empty, whitespace-only, or oversized query)"},
        500: {"description": "Internal server error during pipeline execution"},
    },
)
def execute_query(
    request: QueryRequest,
    generator: GroundedGenerator = Depends(get_grounded_generator),
    human_review_store: HumanReviewStore = Depends(get_human_review_store),
) -> StructuredAIResponse:
    """Execute the existing RAG pipeline and return the unified StructuredAIResponse."""
    request_id = request.id.strip() if request.id and request.id.strip() else f"REQ-{uuid.uuid4()}"

    # Extract integration context supported by the existing RAG engine
    project_id = request.project_id.strip() if request.project_id and request.project_id.strip() else None

    jurisdiction = None
    tenant_id = None
    filter_approved_only = False
    if request.context and isinstance(request.context, dict):
        raw_jur = request.context.get("jurisdiction")
        if raw_jur and isinstance(raw_jur, str) and raw_jur.strip():
            jurisdiction = raw_jur.strip()
        raw_tid = request.context.get("tenant_id")
        if raw_tid and isinstance(raw_tid, str) and raw_tid.strip():
            tenant_id = raw_tid.strip()
        raw_approved = request.context.get("filter_approved_only")
        if raw_approved is None:
            raw_approved = request.context.get("approved_only")
        if raw_approved is not None:
            filter_approved_only = bool(raw_approved)

    logger.info(
        "Received query request [%s]: '%.60s...' (project_id=%s, requirement_ids=%s, advisor_advice_ids=%s, jurisdiction=%s, filter_approved_only=%s)",
        request_id,
        request.query,
        project_id,
        request.requirement_ids,
        request.advisor_advice_ids,
        jurisdiction,
        filter_approved_only,
    )

    try:
        from rag.pipeline.advice_adapter import AdviceRAGAdapter
        adapter = AdviceRAGAdapter(generator=generator)
        result = adapter.execute_from_request(
            request,
            filter_approved_only=filter_approved_only,
            raise_exceptions=True,
        )
        response: StructuredAIResponse = result.response
        if response.metadata.requires_human_review:
            try:
                store = (
                    human_review_store
                    if hasattr(human_review_store, "enqueue_from_response")
                    else get_human_review_store()
                )
                persisted = store.enqueue_from_response(
                    response=response,
                    project_id=project_id,
                    external_status=result.external_status,
                    tenant_id=tenant_id,
                )
                if persisted is not None:
                    logger.info(
                        "Persisted Human Review Queue item '%s' for request [%s] (project_id=%s, status=%s, occurrences=%d)",
                        persisted.review_id,
                        request_id,
                        persisted.project_id,
                        persisted.status,
                        persisted.occurrence_count,
                    )
            except HumanReviewPersistenceError as hr_exc:
                logger.error(
                    "Human Review Queue persistence failed for request [%s] (project_id=%s): %s",
                    request_id,
                    project_id,
                    hr_exc,
                )
        logger.info(
            "Query [%s] completed with status: %s (project_id=%s, grounded=%s, citations=%d, conflicts=%d, workflow_status=%s)",
            request_id,
            response.status.value,
            project_id,
            response.grounded,
            len(response.citations),
            len(response.conflicts),
            result.workflow_status,
        )
        return response
    except (LLMConfigurationError, LLMUnavailableError) as llm_exc:
        logger.error(
            "LLM provider unavailable for regulatory query [%s] (project_id=%s, error_type=%s): %s",
            request_id,
            project_id,
            type(llm_exc).__name__,
            llm_exc,
        )
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="The regulatory LLM generation service is currently unavailable. Please verify configuration or retry shortly.",
        )
    except Exception as e:
        logger.exception(
            "Unexpected error executing regulatory query [%s] (project_id=%s, jurisdiction=%s, filter_approved_only=%s): %s",
            request_id,
            project_id,
            jurisdiction,
            filter_approved_only,
            e,
        )
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="An internal server error occurred while processing the regulatory query.",
        )

