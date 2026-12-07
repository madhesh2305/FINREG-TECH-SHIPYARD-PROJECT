from typing import Any, Dict, List, Optional, Union
from fastapi import APIRouter, Body, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session
from app.db.session import get_db
from app.models.audit import AuditEvent
from app.models.identity import User
from app.models.project import ProjectMember
from app.schemas.advice import AdviceCreate, AdviceUpdate, AdviceResponse
from app.services.advice_service import (
    submit_advice,
    list_project_advice,
    get_advice_by_id,
    update_advice,
)
from app.security.authentication import get_current_user
from app.security.authorization import require_project_member

router = APIRouter(prefix="/projects/{projectId}/advice", tags=["Advice & Reviews"])

@router.post(
    "",
    response_model=AdviceResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Submit Project Advisory Review",
    description="Allows advisors to submit formal opinions, recommendations, and regulatory source citations for a project."
)
def create_advice(
    projectId: Union[int, str],
    request: AdviceCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    _membership: ProjectMember = Depends(require_project_member),
):
    return submit_advice(db=db, project_id=_membership.project_id, request=request, actor=current_user)

@router.get(
    "",
    response_model=List[AdviceResponse],
    status_code=status.HTTP_200_OK,
    summary="List Project Advisory Reviews",
    description="Retrieves all advisory submissions and reviews recorded for the project."
)
def get_all_advice(
    projectId: Union[int, str],
    status: Optional[str] = Query(None, description="Filter by status (DRAFT, SUBMITTED, REVIEWED, ARCHIVED)"),
    db: Session = Depends(get_db),
    _membership: ProjectMember = Depends(require_project_member),
):
    return list_project_advice(db=db, project_id=_membership.project_id, status_filter=status)

@router.get(
    "/{adviceId}",
    response_model=AdviceResponse,
    status_code=status.HTTP_200_OK,
    summary="Get Advisory Review Details",
    description="Retrieves a specific advisory review by ID with source citations and status."
)
def get_single_advice(
    projectId: Union[int, str],
    adviceId: int,
    db: Session = Depends(get_db),
    _membership: ProjectMember = Depends(require_project_member),
):
    return get_advice_by_id(db=db, project_id=_membership.project_id, advice_id=adviceId)

@router.patch(
    "/{adviceId}",
    response_model=AdviceResponse,
    status_code=status.HTTP_200_OK,
    summary="Update Advisory Review / Status Transition",
    description="Updates advice content or status (e.g. project owner reviewing or accepting advice)."
)
def patch_single_advice(
    projectId: Union[int, str],
    adviceId: int,
    request: AdviceUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    _membership: ProjectMember = Depends(require_project_member),
):
    return update_advice(db=db, project_id=_membership.project_id, advice_id=adviceId, request=request, actor=current_user)


def _format_clarification_event(ev: AuditEvent, project_id: int, advice_id: int, reply_ev: Optional[AuditEvent] = None) -> Dict[str, Any]:
    req_vals = ev.new_values if isinstance(ev.new_values, dict) else {}
    msg = (
        req_vals.get("message")
        or req_vals.get("question")
        or req_vals.get("notes")
        or ev.event_description
        or ""
    )
    rep_vals = (reply_ev.new_values if isinstance(reply_ev.new_values, dict) else {}) if reply_ev else {}
    reply_text = rep_vals.get("reply") or rep_vals.get("response") or rep_vals.get("message") if reply_ev else None
    return {
        "clarification_id": ev.audit_event_id,
        "id": ev.audit_event_id,
        "project_id": project_id,
        "advice_id": advice_id,
        "message": msg,
        "question": req_vals.get("question") or msg,
        "notes": req_vals.get("notes") or msg,
        "status": "REPLIED" if reply_ev else "OPEN",
        "reply": reply_text,
        "response": reply_text,
        "requested_by": req_vals.get("requested_by"),
        "replied_by": rep_vals.get("replied_by") if reply_ev else None,
        "replied_at": reply_ev.created_at.isoformat() if (reply_ev and reply_ev.created_at) else None,
        "created_at": ev.created_at.isoformat() if ev.created_at else None,
    }


@router.get(
    "/{adviceId}/clarifications",
    status_code=status.HTTP_200_OK,
    summary="List Advice Clarifications",
    description="Retrieves persisted clarification requests and advisor replies for an advice record."
)
def list_advice_clarifications(
    projectId: Union[int, str],
    adviceId: int,
    db: Session = Depends(get_db),
    _membership: ProjectMember = Depends(require_project_member),
):
    get_advice_by_id(db=db, project_id=_membership.project_id, advice_id=adviceId)
    events = db.query(AuditEvent).filter(
        AuditEvent.project_id == _membership.project_id,
        AuditEvent.entity_type == "Advice",
        AuditEvent.entity_id == adviceId,
        AuditEvent.event_type.in_(["ADVICE_CLARIFICATION_REQUESTED", "ADVICE_CLARIFICATION_REPLIED"]),
    ).order_by(AuditEvent.created_at.asc(), AuditEvent.audit_event_id.asc()).all()

    replies_by_cid: Dict[int, AuditEvent] = {}
    requests: List[AuditEvent] = []
    for ev in events:
        if ev.event_type == "ADVICE_CLARIFICATION_REQUESTED":
            requests.append(ev)
        elif ev.event_type == "ADVICE_CLARIFICATION_REPLIED":
            vals = ev.new_values if isinstance(ev.new_values, dict) else {}
            cid = vals.get("clarification_id")
            if cid is not None:
                try:
                    replies_by_cid[int(cid)] = ev
                except (TypeError, ValueError):
                    pass

    return [
        _format_clarification_event(req_ev, _membership.project_id, adviceId, replies_by_cid.get(req_ev.audit_event_id))
        for req_ev in requests
    ]


@router.post(
    "/{adviceId}/clarifications",
    status_code=status.HTTP_201_CREATED,
    summary="Request Advice Clarification",
    description="Creates a persisted clarification request against an advice record."
)
def create_advice_clarification(
    projectId: Union[int, str],
    adviceId: int,
    payload: Dict[str, Any] = Body(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    _membership: ProjectMember = Depends(require_project_member),
):
    get_advice_by_id(db=db, project_id=_membership.project_id, advice_id=adviceId)
    text = str(payload.get("message") or payload.get("question") or payload.get("notes") or "").strip()
    if len(text) < 3:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Clarification message must be at least 3 characters.",
        )

    ev = AuditEvent(
        project_id=_membership.project_id,
        actor_user_id=current_user.user_id,
        event_type="ADVICE_CLARIFICATION_REQUESTED",
        entity_type="Advice",
        entity_id=adviceId,
        new_values={
            "message": text,
            "question": text,
            "notes": text,
            "requested_by": current_user.full_name or current_user.email,
        },
        event_description=f"Clarification requested on advice #{adviceId}: {text[:180]}",
    )
    db.add(ev)
    db.commit()
    db.refresh(ev)
    return _format_clarification_event(ev, _membership.project_id, adviceId)


@router.post(
    "/{adviceId}/clarifications/{clarificationId}/reply",
    status_code=status.HTTP_200_OK,
    summary="Reply to Advice Clarification",
    description="Persists an advisor reply to a clarification request."
)
def reply_advice_clarification(
    projectId: Union[int, str],
    adviceId: int,
    clarificationId: int,
    payload: Dict[str, Any] = Body(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    _membership: ProjectMember = Depends(require_project_member),
):
    get_advice_by_id(db=db, project_id=_membership.project_id, advice_id=adviceId)
    parent = db.query(AuditEvent).filter(
        AuditEvent.audit_event_id == clarificationId,
        AuditEvent.project_id == _membership.project_id,
        AuditEvent.entity_type == "Advice",
        AuditEvent.entity_id == adviceId,
        AuditEvent.event_type == "ADVICE_CLARIFICATION_REQUESTED",
    ).first()
    if not parent:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Clarification {clarificationId} not found for advice {adviceId}.",
        )

    reply_text = str(payload.get("reply") or payload.get("response") or payload.get("message") or "").strip()
    if len(reply_text) < 3:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Clarification reply must be at least 3 characters.",
        )

    reply_ev = AuditEvent(
        project_id=_membership.project_id,
        actor_user_id=current_user.user_id,
        event_type="ADVICE_CLARIFICATION_REPLIED",
        entity_type="Advice",
        entity_id=adviceId,
        new_values={
            "clarification_id": clarificationId,
            "reply": reply_text,
            "response": reply_text,
            "replied_by": current_user.full_name or current_user.email,
        },
        event_description=f"Clarification #{clarificationId} answered for advice #{adviceId}: {reply_text[:180]}",
    )
    db.add(reply_ev)
    db.commit()
    db.refresh(reply_ev)
    return _format_clarification_event(parent, _membership.project_id, adviceId, reply_ev)
