from typing import Any, Dict, Optional
from datetime import datetime, timezone
from sqlalchemy import or_
from sqlalchemy.orm import Session
from app.models.audit import AuditEvent
from app.schemas.audit import AuditEventResponse

SENSITIVE_KEYS = {"password", "password_hash", "token", "secret", "credentials", "access_token"}

def sanitize_payload(payload: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Sanitize audit payload to remove passwords, tokens, and secrets."""
    if not payload:
        return {}
    sanitized = {}
    for k, v in payload.items():
        if any(sens in k.lower() for sens in SENSITIVE_KEYS):
            sanitized[k] = "[REDACTED]"
        elif isinstance(v, dict):
            sanitized[k] = sanitize_payload(v)
        else:
            sanitized[k] = v
    return sanitized

def log_audit_event(
    db: Session,
    project_id: int,
    actor_user_id: int,
    event_type: str,
    entity_type: str,
    entity_id: int,
    event_description: str,
    old_values: Optional[Dict[str, Any]] = None,
    new_values: Optional[Dict[str, Any]] = None,
) -> AuditEvent:
    """Log an immutable material audit event to audit.audit_events."""
    event = AuditEvent(
        project_id=project_id,
        actor_user_id=actor_user_id,
        event_type=event_type,
        entity_type=entity_type,
        entity_id=entity_id,
        old_values=sanitize_payload(old_values),
        new_values=sanitize_payload(new_values),
        event_description=event_description,
        created_at=datetime.now(timezone.utc),
    )
    db.add(event)
    db.flush()
    return event


def list_project_audit_events(
    db: Session,
    project_id: int,
    event_type: Optional[str] = None,
    limit: int = 100
) -> list[AuditEvent]:
    query = db.query(AuditEvent).filter(AuditEvent.project_id == project_id)
    if event_type:
        query = query.filter(AuditEvent.event_type == event_type)
    return query.order_by(AuditEvent.created_at.desc()).limit(limit).all()

def list_all_audit_events(
    db: Session,
    event_type: Optional[str] = None,
    entity_type: Optional[str] = None,
    search: Optional[str] = None,
    limit: int = 200
) -> list[AuditEvent]:
    """Retrieve platform-wide audit events ordered by creation timestamp."""
    query = db.query(AuditEvent)
    if event_type:
        query = query.filter(AuditEvent.event_type == event_type)
    if entity_type:
        query = query.filter(AuditEvent.entity_type == entity_type)
    if search:
        pattern = f"%{search.strip()}%"
        query = query.filter(
            or_(
                AuditEvent.event_description.ilike(pattern),
                AuditEvent.event_type.ilike(pattern),
                AuditEvent.entity_type.ilike(pattern),
            )
        )
    return query.order_by(AuditEvent.created_at.desc(), AuditEvent.audit_event_id.desc()).limit(limit).all()


def serialize_audit_event(e: AuditEvent) -> AuditEventResponse:
    """Build a canonical AuditEventResponse preserving actor email, role, and project code."""
    actor_name = e.actor.full_name if e.actor else "System"
    actor_email = e.actor.email if e.actor else None
    actor_role = e.actor.role.role_name if (e.actor and e.actor.role) else "Platform"
    project_code = e.project.project_code if e.project else None
    return AuditEventResponse(
        audit_event_id=e.audit_event_id,
        project_id=e.project_id,
        actor_user_id=e.actor_user_id,
        actor_name=actor_name,
        actor_email=actor_email,
        actor_role=actor_role,
        project_code=project_code,
        event_type=e.event_type,
        entity_type=e.entity_type,
        entity_id=e.entity_id,
        old_values=e.old_values or {},
        new_values=e.new_values or {},
        event_description=e.event_description,
        created_at=e.created_at,
    )
