from datetime import datetime, timezone
from typing import Dict, List, Optional, Tuple
from sqlalchemy.orm import Session
from app.core.exceptions import ForbiddenError, NotFoundError, ValidationError
from app.models.audit import AuditEvent
from app.models.identity import User
from app.models.advisor import AdvisorProfile
from app.models.advice import Advice, AdviceSourceLink
from app.models.regulatory import RegulatoryRequirement, RegulatorySource
from app.models.project import ProjectMember
from app.schemas.advice import (
    AdviceCreate,
    AdviceUpdate,
    AdviceResponse,
    AdviceSourceLinkResponse,
    STATUS_NORMALIZATION,
    STATUS_DISPLAY_MAP,
)
from app.services.audit_service import log_audit_event
from app.security.authorization import verify_object_belongs_to_project


def _get_advice_requirement_links(db: Session, advice_ids: List[int]) -> Dict[int, Tuple[Optional[int], Optional[str]]]:
    if not advice_ids:
        return {}
    events = (
        db.query(AuditEvent)
        .filter(
            AuditEvent.entity_type == "ADVICE",
            AuditEvent.entity_id.in_(advice_ids),
            AuditEvent.event_type == "ADVICE_SUBMITTED",
        )
        .order_by(AuditEvent.audit_event_id.asc())
        .all()
    )
    links: Dict[int, Tuple[Optional[int], Optional[str]]] = {}
    for ev in events:
        nv = ev.new_values if isinstance(ev.new_values, dict) else {}
        if ev.entity_id is not None:
            links[ev.entity_id] = (nv.get("requirement_id"), nv.get("requirement_code"))
    return links


def _map_advice_to_response(
    advice: Advice,
    db: Session,
    req_link_map: Optional[Dict[int, Tuple[Optional[int], Optional[str]]]] = None,
) -> AdviceResponse:
    advisor_profile = db.query(AdvisorProfile).filter(AdvisorProfile.advisor_profile_id == advice.advisor_profile_id).first()
    advisor_name = advisor_profile.user.full_name if advisor_profile and advisor_profile.user else None
    advisor_org = advisor_profile.organization_name if advisor_profile else None

    if req_link_map is None:
        req_link_map = _get_advice_requirement_links(db, [advice.advice_id])
    req_id, req_code = req_link_map.get(advice.advice_id, (None, None))

    links = []
    for link in advice.source_links:
        src = db.query(RegulatorySource).filter(RegulatorySource.source_id == link.source_id).first()
        links.append(
            AdviceSourceLinkResponse(
                advice_source_link_id=link.advice_source_link_id,
                source_id=link.source_id,
                reference_note=link.reference_note,
                source_title=src.source_title if src else None,
                citation_reference=src.version_label if src else None,
                created_at=link.created_at,
            )
        )

    return AdviceResponse(
        advice_id=advice.advice_id,
        project_id=advice.project_id,
        advisor_profile_id=advice.advisor_profile_id,
        advisor_name=advisor_name,
        advisor_organization=advisor_org,
        title=advice.title,
        advice_text=advice.advice_text,
        recommendation=advice.recommendation,
        assumptions=advice.assumptions or "",
        advice_status=advice.advice_status,
        display_status=STATUS_DISPLAY_MAP.get(advice.advice_status, advice.advice_status),
        requirement_id=req_id,
        requirement_code=req_code,
        submitted_at=advice.submitted_at,
        updated_at=advice.updated_at,
        source_links=links,
    )

def submit_advice(db: Session, project_id: int, request: AdviceCreate, actor: User) -> AdviceResponse:
    """Submit formal advisory review for a project."""
    from app.models.project import Project

    project = db.query(Project).filter(Project.project_id == project_id).first()
    if project and project.status in ("DISABLED", "ARCHIVED"):
        raise ForbiddenError(f"Project '{project.project_code}' is disabled/archived and cannot accept new advice.")

    # Find or verify advisor profile
    profile = db.query(AdvisorProfile).filter(AdvisorProfile.user_id == actor.user_id).first()
    if not profile:
        if actor.role and (actor.role.role_name or "").strip().upper() == "ADVISOR":
            profile = AdvisorProfile(
                user_id=actor.user_id,
                organization_name="Independent Advisory",
                professional_title="Regulatory & Compliance Advisor",
                specialization="Financial Crime Compliance & Regulatory Strategy",
                bio="Independent regulatory and compliance specialist.",
                created_at=datetime.now(timezone.utc),
                updated_at=datetime.now(timezone.utc),
            )
            db.add(profile)
            db.flush()
        else:
            raise ForbiddenError("Only registered advisors can submit regulatory advice")

    # Normalize status
    raw_status = (request.advice_status or "SUBMITTED").upper().strip()
    status_val = STATUS_NORMALIZATION.get(raw_status)
    if not status_val:
        raise ValidationError(f"Invalid advice status '{request.advice_status}'. Allowed: DRAFT, SUBMITTED, REVIEWED, ARCHIVED")

    # Optional requirement trace linkage (must belong to this project)
    linked_req = None
    if request.requirement_id is not None:
        linked_req = (
            db.query(RegulatoryRequirement)
            .filter(RegulatoryRequirement.requirement_id == request.requirement_id)
            .first()
        )
        if not linked_req:
            raise NotFoundError(f"Regulatory requirement with ID {request.requirement_id} not found")
        verify_object_belongs_to_project(linked_req.project_id, project_id, "Requirement")
    elif request.requirement_code and request.requirement_code.strip():
        linked_req = (
            db.query(RegulatoryRequirement)
            .filter(
                RegulatoryRequirement.project_id == project_id,
                RegulatoryRequirement.requirement_code == request.requirement_code.strip(),
            )
            .first()
        )
        if not linked_req:
            raise NotFoundError(
                f"Regulatory requirement '{request.requirement_code.strip()}' not found in this project"
            )

    now = datetime.now(timezone.utc)
    advice = Advice(
        project_id=project_id,
        advisor_profile_id=profile.advisor_profile_id,
        title=request.title.strip(),
        advice_text=request.advice_text.strip(),
        recommendation=request.recommendation.strip(),
        assumptions=request.assumptions.strip() if request.assumptions else "",
        advice_status=status_val,
        submitted_at=now,
        updated_at=now,
    )
    db.add(advice)
    db.flush()

    # Link sources if provided
    if request.source_links:
        for s_link in request.source_links:
            source = db.query(RegulatorySource).filter(RegulatorySource.source_id == s_link.source_id).first()
            if not source:
                raise NotFoundError(f"Regulatory source with ID {s_link.source_id} not found")
            link = AdviceSourceLink(
                advice_id=advice.advice_id,
                source_id=source.source_id,
                reference_note=s_link.reference_note.strip(),
                created_at=now,
            )
            db.add(link)

    new_audit_values = {
        "advice_id": advice.advice_id,
        "title": advice.title,
        "status": advice.advice_status,
        "recommendation": advice.recommendation,
    }
    if linked_req:
        new_audit_values["requirement_id"] = linked_req.requirement_id
        new_audit_values["requirement_code"] = linked_req.requirement_code

    log_audit_event(
        db=db,
        project_id=project_id,
        actor_user_id=actor.user_id,
        event_type="ADVICE_SUBMITTED",
        entity_type="ADVICE",
        entity_id=advice.advice_id,
        event_description=f"Advice '{advice.title}' submitted by {actor.full_name}",
        new_values=new_audit_values,
    )

    db.commit()
    db.refresh(advice)
    return _map_advice_to_response(advice, db)

def list_project_advice(db: Session, project_id: int, status_filter: Optional[str] = None) -> List[AdviceResponse]:
    """List all advice items for a given project."""
    query = db.query(Advice).filter(Advice.project_id == project_id)
    if status_filter:
        norm_status = STATUS_NORMALIZATION.get(status_filter.upper().strip(), status_filter.upper().strip())
        query = query.filter(Advice.advice_status == norm_status)
    advice_list = query.order_by(Advice.submitted_at.desc()).all()
    req_link_map = _get_advice_requirement_links(db, [a.advice_id for a in advice_list])
    return [_map_advice_to_response(a, db, req_link_map=req_link_map) for a in advice_list]

def get_advice_by_id(db: Session, project_id: int, advice_id: int) -> AdviceResponse:
    """Retrieve a single advice item by ID with BOLA verification."""
    advice = db.query(Advice).filter(Advice.advice_id == advice_id).first()
    if not advice:
        raise NotFoundError(f"Advice with ID {advice_id} not found")
    verify_object_belongs_to_project(advice.project_id, project_id, "Advice")
    return _map_advice_to_response(advice, db)

def update_advice(db: Session, project_id: int, advice_id: int, request: AdviceUpdate, actor: User) -> AdviceResponse:
    """Update advice content or status (e.g. project owner accepts/reviews advice)."""
    advice = db.query(Advice).filter(Advice.advice_id == advice_id).first()
    if not advice:
        raise NotFoundError(f"Advice with ID {advice_id} not found")
    verify_object_belongs_to_project(advice.project_id, project_id, "Advice")

    # W6-ADV-02 Security: An advisor cannot modify advice submitted by another advisor
    if actor.role and actor.role.role_name == "ADVISOR":
        actor_profile = db.query(AdvisorProfile).filter(AdvisorProfile.user_id == actor.user_id).first()
        if not actor_profile or advice.advisor_profile_id != actor_profile.advisor_profile_id:
            raise ForbiddenError("Advisors are not permitted to modify advice submitted by another advisor")

    old_status = advice.advice_status

    if request.title is not None:
        advice.title = request.title.strip()
    if request.advice_text is not None:
        advice.advice_text = request.advice_text.strip()
    if request.recommendation is not None:
        advice.recommendation = request.recommendation.strip()
    if request.assumptions is not None:
        advice.assumptions = request.assumptions.strip()
    if request.advice_status is not None:
        norm_status = STATUS_NORMALIZATION.get(request.advice_status.upper().strip())
        if not norm_status:
            raise ValidationError(f"Invalid status '{request.advice_status}'. Allowed: DRAFT, SUBMITTED, REVIEWED, ARCHIVED")
        advice.advice_status = norm_status

    advice.updated_at = datetime.now(timezone.utc)

    audit_event_type = (
        "ADVICE_ACCEPTED"
        if advice.advice_status == "REVIEWED" and old_status != "REVIEWED"
        else "ADVICE_UPDATED"
    )
    audit_desc = (
        f"Advice '{advice.title}' accepted by {actor.full_name}"
        if audit_event_type == "ADVICE_ACCEPTED"
        else f"Advice '{advice.title}' updated by {actor.full_name}"
    )

    log_audit_event(
        db=db,
        project_id=project_id,
        actor_user_id=actor.user_id,
        event_type=audit_event_type,
        entity_type="ADVICE",
        entity_id=advice.advice_id,
        event_description=audit_desc,
        old_values={"status": old_status},
        new_values={"status": advice.advice_status},
    )

    db.commit()
    db.refresh(advice)
    return _map_advice_to_response(advice, db)
