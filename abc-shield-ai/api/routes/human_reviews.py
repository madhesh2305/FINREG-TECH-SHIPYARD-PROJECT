"""Human Review Queue retrieval and lifecycle routes for AI/RAG service."""

from typing import List, Optional
import logging

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field

from api.dependencies import get_human_review_store
from rag.pipeline.human_review_store import (
    HumanReviewItem,
    HumanReviewPersistenceError,
    HumanReviewStatus,
    HumanReviewStore,
    InvalidReviewTransitionError,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1", tags=["Human Review Queue"])


class HumanReviewUpdateRequest(BaseModel):
    """Payload to transition a persisted Human Review Queue task."""

    status: HumanReviewStatus = Field(..., description="Target status: OPEN, UNDER_REVIEW, RESOLVED, or DISMISSED")
    reviewer_notes: Optional[str] = Field(None, max_length=2000, description="Optional reviewer comments")
    reviewed_by: Optional[str] = Field(None, max_length=255, description="Optional reviewer identifier")


@router.get(
    "/human-reviews",
    response_model=List[HumanReviewItem],
    status_code=status.HTTP_200_OK,
    summary="List persisted AI/RAG Human Review Queue items",
)
def list_human_reviews(
    project_id: Optional[str] = Query(None, description="Filter by project/tenant ID"),
    tenant_id: Optional[str] = Query(None, description="Filter by tenant ID"),
    public_only: bool = Query(False, description="If true, return only public-corpus review items (project_id is null)"),
    review_status: Optional[str] = Query(None, alias="status", description="Filter by review status"),
    include_closed: bool = Query(True, description="Include RESOLVED/DISMISSED items"),
    store: HumanReviewStore = Depends(get_human_review_store),
) -> List[HumanReviewItem]:
    """Retrieve persisted Human Review Queue items across restarts."""
    try:
        return store.list_reviews(
            project_id=project_id,
            tenant_id=tenant_id,
            public_only=public_only,
            status=review_status,
            include_closed=include_closed,
        )
    except HumanReviewPersistenceError as exc:
        logger.exception("Human review list failed: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Unable to retrieve Human Review Queue items.",
        )


@router.get(
    "/projects/{project_id}/human-reviews",
    response_model=List[HumanReviewItem],
    status_code=status.HTTP_200_OK,
    summary="List persisted AI/RAG Human Review Queue items for a project",
)
def list_project_human_reviews(
    project_id: str,
    review_status: Optional[str] = Query(None, alias="status", description="Filter by review status"),
    include_closed: bool = Query(True, description="Include RESOLVED/DISMISSED items"),
    store: HumanReviewStore = Depends(get_human_review_store),
) -> List[HumanReviewItem]:
    """Retrieve persisted Human Review Queue items scoped to a single project."""
    clean_pid = project_id.strip() if isinstance(project_id, str) else ""
    if not clean_pid:
        raise HTTPException(
            status_code=422,
            detail="project_id path parameter cannot be empty or whitespace.",
        )
    try:
        return store.list_reviews(
            project_id=clean_pid,
            public_only=False,
            status=review_status,
            include_closed=include_closed,
        )
    except HumanReviewPersistenceError as exc:
        logger.exception("Project human review list failed (project_id=%s): %s", clean_pid, exc)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Unable to retrieve project Human Review Queue items.",
        )


@router.get(
    "/human-reviews/{review_id}",
    response_model=HumanReviewItem,
    status_code=status.HTTP_200_OK,
    summary="Get a single persisted Human Review Queue item",
)
def get_human_review(
    review_id: str,
    store: HumanReviewStore = Depends(get_human_review_store),
) -> HumanReviewItem:
    """Fetch a single Human Review Queue item by identifier."""
    try:
        item = store.get_review(review_id)
    except HumanReviewPersistenceError as exc:
        logger.exception("Human review get failed: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Unable to load Human Review Queue item.",
        )
    if item is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Human review item '{review_id}' not found.",
        )
    return item


@router.patch(
    "/human-reviews/{review_id}",
    response_model=HumanReviewItem,
    status_code=status.HTTP_200_OK,
    summary="Transition status of a persisted Human Review Queue item",
)
def update_human_review(
    review_id: str,
    payload: HumanReviewUpdateRequest,
    store: HumanReviewStore = Depends(get_human_review_store),
) -> HumanReviewItem:
    """Validate and persist a status transition on a Human Review Queue item."""
    try:
        updated = store.update_status(
            review_id=review_id,
            new_status=payload.status.value,
            reviewer_notes=payload.reviewer_notes,
            reviewed_by=payload.reviewed_by,
        )
    except InvalidReviewTransitionError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        )
    except HumanReviewPersistenceError as exc:
        logger.exception("Human review update failed: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Unable to update Human Review Queue item.",
        )
    if updated is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Human review item '{review_id}' not found.",
        )
    return updated
