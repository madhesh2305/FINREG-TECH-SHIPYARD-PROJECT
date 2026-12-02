import uuid
import logging
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Union
from fastapi import APIRouter, Depends, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.models.project import Project, ProjectMember
from app.models.regulatory import RegulatorySource, RegulatoryRequirement
from app.models.advice import Advice
from app.models.advisor import AdvisorProfile, AdvisorInvitation
from app.models.ai import AIAnalysis, ConflictGap
from app.services.audit_service import log_audit_event
from app.schemas.ai import (
    RetrievalRequest,
    RetrievalResponse,
    RAGAnalyzeRequest,
    RAGCompareRequest,
    AdviceItemPayload,
    QueryRequestPayload,
    CompareRequestPayload,
    RAGHealthResponse,
)
from app.core.rate_limit import ai_query_limiter
from app.security.authorization import require_project_member
from app.security.authentication import get_current_user
from app.security.rag_gateway_guard import (
    GatewayAuthzContext,
    authorize_rag_execution,
    verify_post_retrieval_authorization,
)
from app.models.identity import User
from app.services.ai_service import retrieve_grounded_sources
from app.services.rag_service import (
    StaleAuthorizationError,
    classify_item_approval,
    evaluate_def27_governance,
    get_rag_service_client,
    format_rag_response_for_frontend,
)
from app.core.exceptions import (
    AuthenticationError,
    ConflictError,
    ForbiddenError,
    NotFoundError,
    ValidationError,
    ServiceUnavailableError,
)

logger = logging.getLogger(__name__)

router = APIRouter(tags=["AI Copilot & Intelligence"])


def _raise_for_post_authz_failure(reason: Optional[str]) -> None:
    if reason in ("MEMBERSHIP_REVOKED", "CROSS_TENANT_EVIDENCE_DETECTED"):
        raise ForbiddenError("Project authorization revoked or invalid during retrieval.")
    if reason == "PROJECT_REVOKED":
        raise NotFoundError("Project is no longer active or has been removed.")
    raise ConflictError(f"AUTHORIZATION_STATE_CHANGED: {reason or 'stale_authorization'}")


def _execute_guarded_query(
    db: Session,
    current_user: User,
    raw_project_id: Optional[Union[int, str]],
    *,
    query_text: str,
    tenant_only: bool,
    requirement_ids: Optional[List[str]] = None,
    advisor_advice_ids: Optional[List[Union[int, str]]] = None,
    context: Optional[Dict[str, Any]] = None,
) -> tuple[GatewayAuthzContext, Dict[str, Any]]:
    """Run authorize -> :8001 -> Barrier 3 post-retrieval verification with bounded single retry."""
    rag_client = get_rag_service_client()
    last_reason: Optional[str] = None
    for attempt in (0, 1):
        authz_ctx = authorize_rag_execution(
            db=db,
            current_user=current_user,
            raw_project_id=raw_project_id,
            tenant_only=tenant_only,
            requirement_ids=requirement_ids,
            advisor_advice_ids=advisor_advice_ids,
        )
        try:
            raw_response = rag_client.query_rag(
                query=query_text,
                project_id=authz_ctx.verified_project_id,
                requirement_ids=requirement_ids,
                advisor_advice_ids=advisor_advice_ids,
                context=context,
                scope_tenant_documents=tenant_only,
                authz_ctx=authz_ctx,
            )
        except StaleAuthorizationError as exc:
            last_reason = str(exc)
            if attempt == 0:
                db.expire_all()
                continue
            raise ConflictError(f"AUTHORIZATION_STATE_CHANGED: {last_reason}") from exc

        ok, reason = verify_post_retrieval_authorization(db, authz_ctx, raw_response)
        if ok:
            return authz_ctx, raw_response
        last_reason = reason
        if reason in ("PROJECT_REVOKED", "MEMBERSHIP_REVOKED", "CROSS_TENANT_EVIDENCE_DETECTED"):
            _raise_for_post_authz_failure(reason)
        if attempt == 0:
            db.expire_all()
            continue
        _raise_for_post_authz_failure(reason)

    _raise_for_post_authz_failure(last_reason)
    raise ConflictError("AUTHORIZATION_STATE_CHANGED")


def _execute_guarded_compare(
    db: Session,
    current_user: User,
    raw_project_id: Optional[Union[int, str]],
    *,
    advisor_1: Dict[str, Any],
    advisor_2: Dict[str, Any],
    comparison_id: Optional[str] = None,
    requirement_ids: Optional[List[str]] = None,
    context: Optional[Dict[str, Any]] = None,
) -> tuple[GatewayAuthzContext, Dict[str, Any]]:
    """Run authorize -> :8001 compare -> Barrier 3 post-retrieval verification with bounded single retry."""
    rag_client = get_rag_service_client()
    last_reason: Optional[str] = None
    for attempt in (0, 1):
        authz_ctx = authorize_rag_execution(
            db=db,
            current_user=current_user,
            raw_project_id=raw_project_id,
            tenant_only=False,
            requirement_ids=requirement_ids,
            advisor_advice_ids=None,
        )
        try:
            raw_comp = rag_client.compare_advice(
                advisor_1=advisor_1,
                advisor_2=advisor_2,
                comparison_id=comparison_id,
                project_id=authz_ctx.verified_project_id,
                requirement_ids=requirement_ids,
                context=context,
                authz_ctx=authz_ctx,
            )
        except StaleAuthorizationError as exc:
            last_reason = str(exc)
            if attempt == 0:
                db.expire_all()
                continue
            raise ConflictError(f"AUTHORIZATION_STATE_CHANGED: {last_reason}") from exc

        ok, reason = verify_post_retrieval_authorization(db, authz_ctx, raw_comp)
        if ok:
            return authz_ctx, raw_comp
        last_reason = reason
        if reason in ("PROJECT_REVOKED", "MEMBERSHIP_REVOKED", "CROSS_TENANT_EVIDENCE_DETECTED"):
            _raise_for_post_authz_failure(reason)
        if attempt == 0:
            db.expire_all()
            continue
        _raise_for_post_authz_failure(reason)

    _raise_for_post_authz_failure(last_reason)
    raise ConflictError("AUTHORIZATION_STATE_CHANGED")


@router.post(
    "/projects/{projectId}/ai/retrieve",
    response_model=RetrievalResponse,
    status_code=status.HTTP_200_OK,
    summary="Grounded Regulatory Retrieval",
    description="Retrieves evidence-backed regulatory citations matching the query from verified corpus. Returns NO_SOURCE_FOUND if no evidence exists. Never fabricates citations."
)
def retrieve_citations(
    projectId: Union[int, str],
    request: RetrievalRequest,
    membership: ProjectMember = Depends(require_project_member),
    db: Session = Depends(get_db)
):
    return retrieve_grounded_sources(db=db, project_id=membership.project_id, request=request)


@router.get(
    "/health",
    response_model=RAGHealthResponse,
    status_code=status.HTTP_200_OK,
    summary="RAG Engine Health Check",
    description="Health check to verify RAG engine availability according to Padma's handover spec.",
)
def rag_engine_health():
    """Verify live connectivity from the ShipYard backend to the internal RAG engine."""
    client = get_rag_service_client()
    health_data = client.check_health()
    return {
        "status": "ok",
        "service": "finreg-rag-engine",
        "details": health_data,
    }


@router.get(
    "/rag/health",
    status_code=status.HTTP_200_OK,
    summary="RAG Microservice Health Check",
    description="Probes the connectivity and readiness of the internal ABC Shield AI/RAG microservice.",
)
def rag_service_health():
    """Verify live connectivity from the ShipYard backend to the ABC Shield RAG microservice."""
    client = get_rag_service_client()
    health_data = client.check_health()
    return {
        "status": "healthy" if health_data.get("status") == "connected" else "degraded",
        "service": "FinRegTech ShipYard Backend",
        "rag_microservice": health_data,
    }


def _preserve_tri_state_items(items: Any) -> List[Any]:
    """Preserve explicit vs omitted approval metadata without coercing omitted values to False."""
    if not isinstance(items, list):
        return []
    for item in items:
        if not isinstance(item, dict):
            continue
        item["approval_state"] = classify_item_approval(item)
        if "is_approved_for_rag" in item and isinstance(item["is_approved_for_rag"], bool):
            item["is_approved_for_rag"] = bool(item["is_approved_for_rag"])
    return items


def _apply_def27_response_governance(
    formatted: Dict[str, Any],
    *,
    is_comparison: bool = False,
) -> Dict[str, Any]:
    """Ensure shared DEF-27 governance fields without writing DB review tasks."""
    meta = formatted.setdefault("metadata", {})
    req_review = True if is_comparison else bool(meta.get("requires_human_review", True))
    meta["requires_human_review"] = req_review
    formatted["human_verification_required"] = req_review
    if is_comparison:
        formatted["human_review_required"] = True
        formatted["decision"] = None
    if req_review:
        formatted["user_message"] = "Insufficient approved evidence — human verification required."
    return formatted


def persist_def27_human_review_task(
    *,
    db: Session,
    authz_ctx: GatewayAuthzContext,
    query_text: str,
    raw_response: Dict[str, Any],
) -> Optional[Dict[str, Any]]:
    """Persist or update a deduplicated DEF-27 ConflictGap + AIAnalysis exclusively for /query.

    Uses a single transaction under project_coordination_lock with zero intermediate commits so
    PostgreSQL pg_advisory_xact_lock serializes across backend workers cleanly.
    """
    if authz_ctx.project is None:
        return None

    from app.security.rag_lock_manager import project_coordination_lock

    target_project_id = int(authz_ctx.verified_project_id or authz_ctx.project.project_id)
    canonical_query = " ".join(query_text.split()).lower()

    # Ensure prior read-only snapshot closes cleanly before acquiring the PG advisory xact lock
    if not db.new and not db.dirty and not db.deleted:
        db.rollback()

    with project_coordination_lock(db, target_project_id):
        from sqlalchemy.orm.exc import ObjectDeletedError

        db.expire_all()
        still_exists = (
            db.query(Project.project_id)
            .filter(Project.project_id == target_project_id)
            .first()
        )
        if still_exists is None:
            _raise_for_post_authz_failure("PROJECT_REVOKED")
        try:
            ok, reason = verify_post_retrieval_authorization(db, authz_ctx, raw_response)
        except ObjectDeletedError:
            _raise_for_post_authz_failure("PROJECT_REVOKED")
        if not ok:
            _raise_for_post_authz_failure(reason or "PROJECT_REVOKED")

        open_rows = (
            db.query(ConflictGap, AIAnalysis)
            .join(AIAnalysis, ConflictGap.analysis_id == AIAnalysis.analysis_id)
            .filter(
                ConflictGap.project_id == target_project_id,
                ConflictGap.issue_type == "GAP",
                ConflictGap.review_status.in_(["OPEN", "UNDER_REVIEW"]),
                AIAnalysis.analysis_type == "RAG_VERIFICATION_ROUTING",
            )
            .order_by(ConflictGap.conflict_gap_id.asc())
            .all()
        )
        existing_gap = next(
            (
                gap_row
                for gap_row, an_row in open_rows
                if " ".join((an_row.prompt_text or "").split()).lower() == canonical_query
            ),
            None,
        )

        if existing_gap is None:
            analysis = AIAnalysis(
                project_id=target_project_id,
                analysis_type="RAG_VERIFICATION_ROUTING",
                prompt_text=query_text,
                output_summary="Insufficient approved evidence found; routed to human compliance verification.",
                model_name="finreg-rag-engine",
                analysis_status="COMPLETED",
            )
            db.add(analysis)
            db.flush()

            gap = ConflictGap(
                analysis_id=analysis.analysis_id,
                project_id=target_project_id,
                issue_type="GAP",
                title=f"Evidence Gap: {query_text[:60]}",
                description=f"Query '{query_text}' lacked approved regulatory citations. Routed to human compliance expert for review and verification.",
                severity="MEDIUM",
                review_status="OPEN",
            )
            db.add(gap)
            db.commit()
            db.refresh(gap)
            existing_gap = gap
        else:
            existing_gap.updated_at = datetime.now(timezone.utc)
            db.commit()
            db.refresh(existing_gap)

        return {
            "conflict_gap_id": existing_gap.conflict_gap_id,
            "issue_type": existing_gap.issue_type,
            "title": existing_gap.title,
            "description": existing_gap.description,
            "review_status": existing_gap.review_status,
            "severity": existing_gap.severity,
            "project_id": str(target_project_id),
            "created_at": existing_gap.created_at.isoformat(),
        }


@router.post(
    "/rag/compare",
    status_code=status.HTTP_200_OK,
    summary="Compare Advisor Advice Positions",
    description="Compares two advisor positions against the canonical ABC Shield regulatory corpus. Enforces project access and non-adjudication.",
    dependencies=[Depends(ai_query_limiter)],
)
def compare_advisor_advice(
    payload: RAGCompareRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Compare two advisor advice positions using the ABC Shield RAG comparator."""
    authz_ctx, raw_comp = _execute_guarded_compare(
        db=db,
        current_user=current_user,
        raw_project_id=payload.resolved_project_id,
        advisor_1=payload.advisor_1.model_dump(),
        advisor_2=payload.advisor_2.model_dump(),
        comparison_id=payload.comparison_id,
        context=payload.context,
    )
    project = authz_ctx.project
    formatted = format_rag_response_for_frontend(
        raw_comp,
        query_text=f"Comparison: {payload.advisor_1.advisor_name or 'Advisor 1'} vs {payload.advisor_2.advisor_name or 'Advisor 2'}",
        project_id=project.project_id if project else None,
    )
    if raw_comp.get("comparison_id"):
        formatted["comparison_id"] = raw_comp["comparison_id"]
    if raw_comp.get("advisor_1"):
        formatted["advisor_1"] = raw_comp["advisor_1"]
    if raw_comp.get("advisor_2"):
        formatted["advisor_2"] = raw_comp["advisor_2"]
    if "differences" in raw_comp:
        formatted["differences"] = raw_comp["differences"]
    return _apply_def27_response_governance(formatted, is_comparison=True)


@router.post(
    "/rag/analyze",
    status_code=status.HTTP_200_OK,
    summary="Grounded RAG & Conflict Analysis",
    description="Authenticates caller, validates project authorization, queries ABC Shield AI/RAG microservice, and returns structured findings.",
    dependencies=[Depends(ai_query_limiter)],
)
def analyze_rag(
    payload: RAGAnalyzeRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Execute authenticated, project-isolated regulatory analysis via the ABC Shield RAG microservice."""
    query_text = payload.query.strip() if payload.query else ""
    if not query_text:
        raise ValidationError("Query cannot be empty or whitespace-only.")

    target_pid = payload.resolved_project_id
    pre_ctx = authorize_rag_execution(
        db=db,
        current_user=current_user,
        raw_project_id=target_pid,
        tenant_only=False,
        requirement_ids=payload.requirement_ids,
        advisor_advice_ids=payload.advisor_advice_ids,
    )
    project = pre_ctx.project

    # Project Advice Comparison (from verified same-project DB records when 2+ advice IDs requested)
    if project and payload.advisor_advice_ids and len(payload.advisor_advice_ids) >= 2:
        advisor_1 = _resolve_compare_advisor_record(db, project, str(payload.advisor_advice_ids[0]))
        advisor_2 = _resolve_compare_advisor_record(db, project, str(payload.advisor_advice_ids[1]))
        if str(advisor_1.get("advice_id") or "").upper() == str(advisor_2.get("advice_id") or "").upper():
            raise ValidationError("Select two distinct advisor advice records to compare.")
        _, raw_comp = _execute_guarded_compare(
            db=db,
            current_user=current_user,
            raw_project_id=target_pid,
            advisor_1=advisor_1,
            advisor_2=advisor_2,
            comparison_id=f"CMP-{uuid.uuid4().hex[:6].upper()}",
            requirement_ids=payload.requirement_ids,
            context=payload.context,
        )
        formatted_comp = format_rag_response_for_frontend(
            raw_comp, query_text=query_text, project_id=project.project_id
        )
        return _apply_def27_response_governance(formatted_comp, is_comparison=True)

    # Standard Grounded Regulatory RAG Query with Barrier 3 Post-Verification
    authz_ctx, raw_response = _execute_guarded_query(
        db=db,
        current_user=current_user,
        raw_project_id=target_pid,
        query_text=query_text,
        tenant_only=False,
        requirement_ids=payload.requirement_ids,
        advisor_advice_ids=payload.advisor_advice_ids,
        context=payload.context,
    )
    formatted = format_rag_response_for_frontend(
        raw_response,
        query_text=query_text,
        project_id=authz_ctx.project.project_id if authz_ctx.project else None,
    )
    return _apply_def27_response_governance(formatted, is_comparison=False)


@router.post(
    "/query",
    status_code=status.HTTP_200_OK,
    summary="Process Regulatory Intelligence Query",
    description="Process regulatory queries and return synthesized answers, evidence chunks, citations, and conflict detection.",
    dependencies=[Depends(ai_query_limiter)],
)
def rag_query_endpoint(
    payload: QueryRequestPayload,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Unified POST /api/v1/query endpoint for regulatory intelligence retrieval and synthesis."""
    query_text = (payload.query or "").strip()
    if not query_text:
        raise ValidationError("Query cannot be empty or whitespace-only.")

    target_pid = payload.resolved_project_id
    ctx = dict(payload.context) if payload.context else {}
    include_public_corpus = bool(ctx.pop("include_public_corpus", False))
    if payload.filter_approved_only:
        ctx["filter_approved_only"] = True

    authz_ctx, raw_response = _execute_guarded_query(
        db=db,
        current_user=current_user,
        raw_project_id=target_pid,
        query_text=query_text,
        tenant_only=bool(target_pid is not None and not include_public_corpus),
        requirement_ids=payload.requirement_ids,
        advisor_advice_ids=payload.advisor_advice_ids,
        context=ctx or None,
    )
    project = authz_ctx.project

    # Preserve tri-state approval flags cleanly without converting omitted metadata to False
    citations = _preserve_tri_state_items(raw_response.get("citations", []))
    retrieved = _preserve_tri_state_items(raw_response.get("retrieved_evidence", []))
    provenance = _preserve_tri_state_items(raw_response.get("provenance", []))

    # Relationship Types: Label complementary regulations as conflict_type: "OVERLAP"
    conflicts = _preserve_tri_state_items(raw_response.get("conflicts", []))
    for conf in conflicts:
        if not isinstance(conf, dict):
            continue
        rel_str = str(conf.get("relationship", "")).lower()
        if "overlap" in rel_str or "complementary" in rel_str or conf.get("conflict_type") in ("COMPLEMENTARY", "COMPATIBLE", None, ""):
            conf["conflict_type"] = "OVERLAP"

    # Also build UI-ready findings for full compatibility with Harshini's AiRagFindingsView.jsx
    formatted = format_rag_response_for_frontend(
        raw_response,
        query_text=query_text,
        project_id=project.project_id if project else None,
    )

    result = dict(raw_response)
    result["request_id"] = raw_response.get("request_id") or formatted.get("request_id")
    result["query"] = query_text
    result["status"] = raw_response.get("status") or formatted.get("status")
    result["grounded"] = bool(raw_response.get("grounded", formatted.get("grounded", False)))
    result["answer"] = raw_response.get("answer") or formatted.get("answer")
    result["gap"] = raw_response.get("gap") if raw_response.get("gap") is not None else formatted.get("gap")
    result["citations"] = citations
    result["provenance"] = provenance
    result["conflicts"] = conflicts
    result["retrieved_evidence"] = retrieved

    gov = evaluate_def27_governance(result, is_comparison=False)

    # Metadata count synchronization using deduplicated DEF-27 governance evaluation
    meta = dict(raw_response.get("metadata", {}) or {})
    meta["retrieved_count"] = len(retrieved)
    meta["approved_evidence_count"] = gov["approved_evidence_count"]
    meta["unique_evidence_count"] = gov["unique_evidence_count"]
    meta["unapproved_evidence_count"] = gov["unapproved_evidence_count"]
    meta["omitted_approval_evidence_count"] = gov["omitted_approval_evidence_count"]
    meta["approval_state"] = gov["approval_state"]
    meta["citation_count"] = len(citations)
    meta["conflict_count"] = len(conflicts)
    meta["has_gap"] = gov["has_gap"]
    meta["has_candidate_evidence"] = gov["has_candidate_evidence"]

    if gov["requires_human_review"]:
        meta["requires_human_review"] = True
        result["human_verification_required"] = True
        result["user_message"] = "Insufficient approved evidence — human verification required."
        result["human_review_task"] = persist_def27_human_review_task(
            db=db,
            authz_ctx=authz_ctx,
            query_text=query_text,
            raw_response=raw_response,
        )
    else:
        meta["requires_human_review"] = False
        result["human_verification_required"] = False

    result["metadata"] = meta
    result["findings"] = formatted.get("findings", [])

    return result


def _resolve_compare_advisor_record(
    db: Session,
    project: Optional[Project],
    raw_id: Optional[str],
) -> Dict[str, Any]:
    """Resolve and authorize a persisted advisor advice record strictly within the requested project."""
    clean_id = str(raw_id).strip() if raw_id is not None else ""
    if not clean_id:
        raise ValidationError(
            "Persisted advisor advice identifiers ('advisor_1_id' and 'advisor_2_id') are required for comparison."
        )
    if project is None:
        raise ValidationError(
            "An active authorized project is required when comparing persisted advisor advice records."
        )

    from app.security.rag_gateway_guard import _parse_numeric_advice_id
    parsed_id = _parse_numeric_advice_id(clean_id)
    if parsed_id is None or parsed_id <= 0:
        raise NotFoundError(f"Advice '{raw_id}' not found in project.")

    rec = db.query(Advice).filter(
        Advice.advice_id == parsed_id,
        Advice.project_id == project.project_id,
    ).first()
    if not rec:
        raise NotFoundError(f"Advice '{raw_id}' not found in project.")

    advisor_profile = db.query(AdvisorProfile).filter(
        AdvisorProfile.advisor_profile_id == rec.advisor_profile_id
    ).first()
    if not advisor_profile:
        raise ForbiddenError(f"Advisor profile for advice '{raw_id}' is unauthorized or unavailable.")

    advisor_user = db.query(User).filter(User.user_id == advisor_profile.user_id).first()
    if not advisor_user or not bool(getattr(advisor_user, "is_active", False)):
        raise ForbiddenError(f"Advisor account for advice '{raw_id}' is inactive or unauthorized.")

    advisor_membership = db.query(ProjectMember).filter(
        ProjectMember.project_id == project.project_id,
        ProjectMember.user_id == advisor_user.user_id,
    ).first()
    if not advisor_membership:
        raise ForbiddenError(f"Advisor for advice '{raw_id}' is not an authorized member of this project.")
    if str(advisor_membership.member_status or "").upper() != "ACTIVE":
        raise ForbiddenError(f"Advisor access for advice '{raw_id}' has been revoked in this project.")

    latest_inv = (
        db.query(AdvisorInvitation)
        .filter(
            AdvisorInvitation.project_id == project.project_id,
            func.lower(AdvisorInvitation.advisor_email) == (advisor_user.email or "").strip().lower(),
        )
        .order_by(AdvisorInvitation.invitation_id.desc())
        .first()
    )
    if latest_inv is not None and str(latest_inv.invitation_status or "").upper() == "REVOKED":
        raise ForbiddenError(f"Advisor invitation for advice '{raw_id}' has been revoked in this project.")

    advice_text = (rec.advice_text or rec.recommendation or rec.title or "").strip()
    if not advice_text:
        raise ValidationError(f"Advice '{raw_id}' contains no advice text to compare.")

    return {
        "advice_id": f"ADV-{rec.advice_id}",
        "advisor_name": advisor_user.full_name,
        "firm": advisor_profile.organization_name,
        "domain": advisor_profile.specialization,
        "advice_text": advice_text,
        "source_reference": rec.title,
    }


@router.post(
    "/compare",
    status_code=status.HTTP_200_OK,
    summary="Compare Advisor Advice Positions",
    description="Compare advice given by two independent advisors against regulatory corpus.",
    dependencies=[Depends(ai_query_limiter)],
)
def rag_compare_endpoint(
    payload: CompareRequestPayload,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Unified POST /api/v1/compare endpoint comparing two advisor positions."""
    target_pid = payload.resolved_project_id
    pre_ctx = authorize_rag_execution(
        db=db,
        current_user=current_user,
        raw_project_id=target_pid,
        tenant_only=False,
    )
    project = pre_ctx.project

    if payload.advisor_1:
        adv_1_dict = payload.advisor_1.model_dump()
    else:
        adv_1_dict = _resolve_compare_advisor_record(db, project, payload.advisor_1_id)

    if payload.advisor_2:
        adv_2_dict = payload.advisor_2.model_dump()
    else:
        adv_2_dict = _resolve_compare_advisor_record(db, project, payload.advisor_2_id)

    id_1 = str(adv_1_dict.get("advice_id") or "").strip().upper()
    id_2 = str(adv_2_dict.get("advice_id") or "").strip().upper()
    if id_1 and id_2 and id_1 == id_2:
        raise ValidationError("Select two distinct advisor advice records to compare.")

    ctx = dict(payload.context) if payload.context else {}
    if payload.topic:
        ctx["topic"] = payload.topic

    authz_ctx, raw_comp = _execute_guarded_compare(
        db=db,
        current_user=current_user,
        raw_project_id=target_pid,
        advisor_1=adv_1_dict,
        advisor_2=adv_2_dict,
        comparison_id=payload.comparison_id,
        context=ctx or None,
    )
    effective_pid = authz_ctx.project.project_code if authz_ctx.project else None

    raw_comp.setdefault("is_fallback", False)
    raw_comp.setdefault("source_mode", "LIVE_RAG")
    raw_comp.setdefault("service_status", "CONNECTED")
    raw_comp["human_review_required"] = True
    raw_comp["human_verification_required"] = True
    raw_comp["decision"] = None

    # 3. Preserve tri-state approval flags on citations, provenance & relationships without coercing omitted values
    raw_comp["citations"] = _preserve_tri_state_items(raw_comp.get("citations", []))
    raw_comp["provenance"] = _preserve_tri_state_items(raw_comp.get("provenance", []))
    raw_comp["retrieved_evidence"] = _preserve_tri_state_items(raw_comp.get("retrieved_evidence", []))

    # 4. Complementary regulations labeled as conflict_type: "OVERLAP"
    relationships = _preserve_tri_state_items(raw_comp.get("relationships", []))
    for r in relationships:
        if not isinstance(r, dict):
            continue
        rel_str = str(r.get("relationship", "")).lower()
        if "overlap" in rel_str or "complementary" in rel_str or r.get("conflict_type") in ("COMPLEMENTARY", "COMPATIBLE", None, ""):
            r["conflict_type"] = "OVERLAP"
    raw_comp["relationships"] = relationships

    # 5. Ensure traceability object is populated
    if not raw_comp.get("traceability"):
        raw_comp["traceability"] = {
            "comparison_id": raw_comp.get("comparison_id"),
            "project_id": effective_pid,
            "advisor_ids": [adv_1_dict.get("advice_id"), adv_2_dict.get("advice_id")],
            "jurisdiction": "United Kingdom",
            "regulatory_area": "AML / CTF & MLR 2017",
            "timestamp": datetime.now(timezone.utc).isoformat(),
        }

    # 6. Ensure UI-formatted conflicts, findings & DEF-27 metadata for seamless frontend rendering
    formatted = format_rag_response_for_frontend(
        raw_comp,
        query_text=f"Comparison: {adv_1_dict.get('advisor_name', 'Advisor 1')} vs {adv_2_dict.get('advisor_name', 'Advisor 2')}",
        project_id=project.project_id if project else None,
    )
    raw_comp["conflicts"] = formatted.get("conflicts", [])
    raw_comp["findings"] = formatted.get("findings", [])
    meta = dict(formatted.get("metadata", {}))
    meta["requires_human_review"] = True
    raw_comp["metadata"] = meta

    return raw_comp

class HumanReviewStatusUpdate(BaseModel):
    review_status: str = Field(..., description="Review status: OPEN, UNDER_REVIEW, RESOLVED, DISMISSED")
    resolution_notes: Optional[str] = None

@router.get(
    "/projects/{projectId}/human-reviews",
    status_code=status.HTTP_200_OK,
    summary="List Project Human Review Tasks",
    description="Returns open and pending regulatory human review tasks for unapproved or gapped AI queries (DEF-27)."
)
def list_project_human_reviews(
    projectId: Union[int, str],
    status_filter: Optional[str] = Query(None, alias="status"),
    membership: ProjectMember = Depends(require_project_member),
    db: Session = Depends(get_db)
):
    query = db.query(ConflictGap).filter(ConflictGap.project_id == membership.project_id)
    if status_filter:
        query = query.filter(ConflictGap.review_status.ilike(status_filter.strip()))
    reviews = query.order_by(ConflictGap.created_at.desc()).all()
    return [
        {
            "conflict_gap_id": r.conflict_gap_id,
            "project_id": str(membership.project_id),
            "issue_type": r.issue_type,
            "title": r.title,
            "description": r.description,
            "severity": r.severity,
            "review_status": r.review_status,
            "created_at": r.created_at.isoformat() if r.created_at else None,
            "updated_at": r.updated_at.isoformat() if r.updated_at else None,
        }
        for r in reviews
    ]

@router.patch(
    "/projects/{projectId}/human-reviews/{reviewId}",
    status_code=status.HTTP_200_OK,
    summary="Update / Resolve Human Review Task",
    description="Allows authorized reviewer to resolve, dismiss, or progress a human verification item (DEF-27)."
)
def update_project_human_review(
    projectId: Union[int, str],
    reviewId: int,
    payload: HumanReviewStatusUpdate,
    membership: ProjectMember = Depends(require_project_member),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    review = db.query(ConflictGap).filter(
        ConflictGap.conflict_gap_id == reviewId,
        ConflictGap.project_id == membership.project_id
    ).first()

    if not review:
        raise NotFoundError(f"Human review task #{reviewId} not found in this project.")

    target_status = payload.review_status.strip().upper()
    if target_status not in ("OPEN", "UNDER_REVIEW", "RESOLVED", "DISMISSED"):
        raise ValidationError("Invalid review_status. Must be OPEN, UNDER_REVIEW, RESOLVED, or DISMISSED.")

    old_status = review.review_status
    review.review_status = target_status
    if payload.resolution_notes:
        review.description = f"{review.description} [Resolution: {payload.resolution_notes}]"
    review.updated_at = datetime.now(timezone.utc)
    log_audit_event(
        db=db,
        project_id=membership.project_id,
        actor_user_id=current_user.user_id,
        event_type="HUMAN_REVIEW_UPDATED",
        entity_type="CONFLICT_GAP",
        entity_id=review.conflict_gap_id,
        event_description=f"Human review #{review.conflict_gap_id} status updated from '{old_status}' to '{target_status}' by {current_user.full_name}",
        old_values={"review_status": old_status},
        new_values={"review_status": target_status, "resolution_notes": payload.resolution_notes}
    )
    db.commit()
    db.refresh(review)

    return {
        "conflict_gap_id": review.conflict_gap_id,
        "project_id": str(membership.project_id),
        "issue_type": review.issue_type,
        "title": review.title,
        "description": review.description,
        "severity": review.severity,
        "review_status": review.review_status,
        "updated_at": review.updated_at.isoformat()
    }
