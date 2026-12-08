"""Zero-schema RAG gateway authorization, visibility scoping, HMAC signing, and recovery helpers."""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
import hmac
import json
import secrets
import time
import uuid
from typing import Any, Dict, FrozenSet, Iterable, List, Optional, Tuple, Union
from urllib.parse import quote

from sqlalchemy import inspect, or_
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.exceptions import (
    AuthenticationError,
    ConflictError,
    ForbiddenError,
    NotFoundError,
    ValidationError,
)
from app.models.advice import Advice
from app.models.attachment import ProjectAttachment
from app.models.audit import AuditEvent
from app.models.identity import User
from app.models.project import Project, ProjectMember
from app.models.regulatory import RegulatoryRequirement
from app.services.audit_service import log_audit_event

CORPUS_PUBLIC_CANONICAL_ONLY = "PUBLIC_CANONICAL_ONLY"
CORPUS_PROJECT_TENANT_ONLY = "PROJECT_TENANT_ONLY"
CORPUS_PUBLIC_AND_PROJECT_TENANT = "PUBLIC_AND_PROJECT_TENANT"

_EPOCH_RELEVANT_EVENTS = frozenset({
    "PROJECT_CREATED",
    "ATTACHMENT_UPLOADED",
    "RAG_DOC_STAGING",
    "RAG_DOC_ACTIVATED",
    "RAG_DOC_REVOKING",
    "RAG_DOC_DEACTIVATED",
    "RAG_RECOVERY_PENDING",
    "RAG_RECOVERY_RESOLVED",
    "PROJECT_ATTACHMENT_REMOVED",
    "PROJECT_DISABLED",
    "PROJECT_UPDATED",
    "RAG_PROJECT_DELETING",
    "PROJECT_DELETED",
})


@dataclass(frozen=True)
class GatewayAuthzContext:
    """Authoritative PostgreSQL-derived security & document allowlist context."""

    actor_user_id: int
    project: Optional[Project]
    verified_project_id: Optional[str]
    corpus_scope: str
    authorized_doc_ids: Tuple[str, ...]
    authorized_doc_set: FrozenSet[str]
    authz_epoch: int
    grant_id: str
    grant_sha256: str
    grant_mode: str


def derive_attachment_visibility(attachment: ProjectAttachment) -> str:
    """Derive document visibility from existing ProjectAttachment.category without schema changes."""
    cat = str(getattr(attachment, "category", "") or "").strip().upper()
    if cat.startswith(("USER_PRIVATE", "PRIVATE")):
        return "USER_PRIVATE"
    return "PROJECT_SHARED"


def compute_grant_sha256(sorted_doc_ids: Iterable[str]) -> str:
    canonical = json.dumps(list(sorted_doc_ids), separators=(",", ":"), ensure_ascii=True).encode("utf-8")
    return hashlib.sha256(canonical).hexdigest()


def sign_internal_request(
    method: str,
    path: str,
    query_string: str = "",
    body_bytes: bytes = b"",
    *,
    verified_user_id: Union[int, str],
    verified_project_id: Optional[Union[int, str]],
    corpus_scope: str,
    project_authz_epoch: int = 0,
    authz_mode: str = "SCOPED_EMPTY",
    authz_count: int = 0,
    authz_grant_id: str = "",
    authz_grant_sha256: Optional[str] = None,
) -> Dict[str, str]:
    """Construct canonical HMAC-SHA256 internal headers aligned with abc-shield-ai ASGI verifier."""
    if not path.startswith("/"):
        raise ValueError("Internal path must start with '/'.")
    # Ensure path is ASCII percent-encoded deterministically
    safe_path = quote(path, safe="/:@-._~!$&'()*+,;=%")
    ts = str(int(time.time()))
    nonce = secrets.token_hex(16)
    key_id = settings.RAG_INTERNAL_KEY_ID
    service_id = settings.RAG_INTERNAL_SERVICE_ID
    pid_str = "" if verified_project_id is None else str(verified_project_id)
    grant_sha = authz_grant_sha256 if authz_grant_sha256 is not None else compute_grant_sha256(())
    body_sha = hashlib.sha256(body_bytes).hexdigest()

    canonical_lines = [
        method.strip().upper(),
        safe_path,
        query_string or "",
        service_id,
        key_id,
        ts,
        nonce,
        str(verified_user_id),
        pid_str,
        corpus_scope,
        str(project_authz_epoch),
        authz_mode,
        str(authz_count),
        authz_grant_id or "",
        grant_sha,
        body_sha,
    ]
    canonical_str = "\n".join(canonical_lines)
    sig = hmac.new(
        settings.RAG_INTERNAL_SERVICE_SECRET.encode("utf-8"),
        canonical_str.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()

    return {
        "X-Internal-Service-Id": service_id,
        "X-Internal-Key-Id": key_id,
        "X-Internal-Timestamp": ts,
        "X-Internal-Nonce": nonce,
        "X-Verified-User-Id": str(verified_user_id),
        "X-Verified-Project-Id": pid_str,
        "X-Corpus-Scope": corpus_scope,
        "X-Project-Authz-Epoch": str(project_authz_epoch),
        "X-Authz-Mode": authz_mode,
        "X-Authz-Count": str(authz_count),
        "X-Authz-Grant-Id": authz_grant_id or "",
        "X-Authz-Grant-SHA256": grant_sha,
        "X-Internal-Body-SHA256": body_sha,
        "X-Internal-Signature": sig,
    }


def _resolve_project_strict(db: Session, raw_pid: Union[int, str]) -> Optional[Project]:
    """Resolve project strictly by exact integer ID or exact project_code (no hardcoded PRJ-001 alias)."""
    if isinstance(raw_pid, int) or (isinstance(raw_pid, str) and str(raw_pid).strip().isdigit()):
        return db.query(Project).filter(Project.project_id == int(str(raw_pid).strip())).first()
    code = str(raw_pid).strip()
    if not code:
        return None
    return db.query(Project).filter(Project.project_code == code).first()


def _parse_numeric_advice_id(raw_id: Union[int, str]) -> Optional[int]:
    if isinstance(raw_id, int):
        return raw_id
    s = str(raw_id).strip()
    if s.isdigit():
        return int(s)
    if s.upper().startswith("ADV-"):
        tail = s[4:].strip()
        if tail.isdigit():
            return int(tail)
    return None


def _is_project_deleting(db: Session, project_id: int) -> bool:
    """Return True if the latest project-level lifecycle event marks the project as deleting/deleted."""
    ev = (
        db.query(AuditEvent)
        .filter(
            AuditEvent.entity_type == "PROJECT",
            AuditEvent.entity_id == project_id,
            AuditEvent.event_type.in_(("PROJECT_CREATED", "RAG_PROJECT_DELETING", "PROJECT_DELETED")),
        )
        .order_by(AuditEvent.audit_event_id.desc())
        .first()
    )
    return bool(ev is not None and ev.event_type in ("RAG_PROJECT_DELETING", "PROJECT_DELETED"))


def _make_public_canonical_context(actor_user_id: int) -> GatewayAuthzContext:
    """Construct an empty-project PUBLIC_CANONICAL_ONLY authorization context."""
    return GatewayAuthzContext(
        actor_user_id=actor_user_id,
        project=None,
        verified_project_id=None,
        corpus_scope=CORPUS_PUBLIC_CANONICAL_ONLY,
        authorized_doc_ids=(),
        authorized_doc_set=frozenset(),
        authz_epoch=0,
        grant_id="",
        grant_sha256=compute_grant_sha256(()),
        grant_mode="NONE",
    )


def compute_project_authz_state(
    db: Session,
    project_id: int,
    actor_user_id: int,
) -> Tuple[Tuple[str, ...], int, bool]:
    """Compute (sorted_authorized_doc_ids, monotonic_epoch, is_project_deleting) from existing PG tables."""
    events = (
        db.query(AuditEvent)
        .filter(
            or_(
                AuditEvent.project_id == project_id,
                (AuditEvent.entity_type == "PROJECT") & (AuditEvent.entity_id == project_id),
            ),
            AuditEvent.event_type.in_(tuple(_EPOCH_RELEVANT_EVENTS)),
        )
        .order_by(AuditEvent.audit_event_id.asc())
        .all()
    )

    is_deleting = False
    for ev in events:
        if ev.entity_type == "PROJECT" and ev.entity_id is not None and int(ev.entity_id) == project_id:
            if ev.event_type == "PROJECT_CREATED":
                is_deleting = False
            elif ev.event_type in ("RAG_PROJECT_DELETING", "PROJECT_DELETED"):
                is_deleting = True
    epoch = max((int(ev.audit_event_id) for ev in events), default=0)

    # Track per-attachment latest lifecycle block/staging state from append-only audit events
    doc_state: Dict[int, str] = {}
    for ev in events:
        if ev.entity_type == "ATTACHMENT" and ev.entity_id is not None:
            eid = int(ev.entity_id)
            if ev.event_type == "ATTACHMENT_UPLOADED":
                doc_state.pop(eid, None)
            elif ev.event_type in ("RAG_DOC_REVOKING", "RAG_DOC_DEACTIVATED", "RAG_RECOVERY_PENDING", "PROJECT_ATTACHMENT_REMOVED"):
                doc_state[eid] = "BLOCKED"
            elif ev.event_type == "RAG_DOC_STAGING":
                doc_state[eid] = "STAGING"
            elif ev.event_type == "RAG_DOC_ACTIVATED":
                doc_state[eid] = "ACTIVE"

    bind = db.get_bind()
    schema_name = "project_management" if bind.dialect.name == "postgresql" else None
    if inspect(bind).has_table("project_attachments", schema=schema_name):
        attachments = (
            db.query(ProjectAttachment)
            .filter(ProjectAttachment.project_id == project_id)
            .order_by(ProjectAttachment.attachment_id.asc())
            .all()
        )
    else:
        attachments = []
    active_member_ids = {
        int(m.user_id)
        for m in db.query(ProjectMember)
        .filter(
            ProjectMember.project_id == project_id,
            ProjectMember.member_status == "ACTIVE",
        )
        .all()
    }
    allowed_ids: List[str] = []
    for att in attachments:
        st = doc_state.get(int(att.attachment_id), "ACTIVE")
        if st in ("BLOCKED", "STAGING"):
            continue
        vis = derive_attachment_visibility(att)
        if vis == "USER_PRIVATE":
            if int(att.uploaded_by) != int(actor_user_id):
                continue
            if int(att.uploaded_by) not in active_member_ids:
                continue
        allowed_ids.append(str(att.attachment_id))

    if len(allowed_ids) > settings.RAG_MAX_PROJECT_AUTHZ_DOCS:
        raise ValidationError(
            f"AUTHORIZED_DOC_LIMIT_EXCEEDED: Project has {len(allowed_ids)} authorized documents, exceeding limit {settings.RAG_MAX_PROJECT_AUTHZ_DOCS}."
        )

    allowed_ids.sort()
    return tuple(allowed_ids), epoch, is_deleting


def authorize_rag_execution(
    db: Session,
    current_user: Optional[User],
    raw_project_id: Optional[Union[int, str]],
    *,
    tenant_only: bool = False,
    public_only: bool = False,
    requirement_ids: Optional[List[str]] = None,
    advisor_advice_ids: Optional[List[Union[int, str]]] = None,
) -> GatewayAuthzContext:
    """Validate JWT user, project existence/status, active membership, BOLA IDs, and allowlist grant."""
    if not current_user or not getattr(current_user, "is_active", False):
        raise AuthenticationError("Authentication required to access regulatory AI intelligence.")

    if public_only and tenant_only:
        raise ValidationError("Conflicting corpus scope parameters: public_only cannot be combined with tenant_only.")

    if raw_project_id is None or (isinstance(raw_project_id, str) and not raw_project_id.strip()):
        if requirement_ids or advisor_advice_ids:
            raise ValidationError(
                "projectId or project_id is required when referencing project requirements or advisor advice."
            )
        if tenant_only:
            raise ValidationError("A valid project_id is required for tenant-scoped queries.")
        return _make_public_canonical_context(int(current_user.user_id))

    project = _resolve_project_strict(db, raw_project_id)
    if not project:
        raise NotFoundError(f"Project '{raw_project_id}' not found")

    if project.status in ("DISABLED", "ARCHIVED"):
        raise ForbiddenError(
            f"Project '{project.project_code}' is {project.status.lower()} and cannot execute AI/RAG queries."
        )

    # Strict project membership check without platform ADMIN bypass
    membership = db.query(ProjectMember).filter(
        ProjectMember.project_id == project.project_id,
        ProjectMember.user_id == current_user.user_id,
        ProjectMember.member_status == "ACTIVE",
    ).first()
    if not membership:
        raise ForbiddenError(f"You are not an active member of project '{raw_project_id}'")

    # BOLA checks for requirement_ids
    if requirement_ids:
        for req_code in requirement_ids:
            req_str = str(req_code).strip()
            req = db.query(RegulatoryRequirement).filter(
                RegulatoryRequirement.project_id == project.project_id,
                (RegulatoryRequirement.requirement_code == req_str)
                | (RegulatoryRequirement.requirement_id == int(req_str) if req_str.isdigit() else False),
            ).first()
            if not req:
                raise NotFoundError(f"Requirement '{req_code}' not found in project '{raw_project_id}'")

    # BOLA checks for advisor_advice_ids (validate every ID strictly — never skip non-digit strings)
    if advisor_advice_ids:
        for raw_adv in advisor_advice_ids:
            parsed_adv_id = _parse_numeric_advice_id(raw_adv)
            if parsed_adv_id is None:
                raise NotFoundError(f"Advice '{raw_adv}' not found in project '{raw_project_id}'")
            adv = db.query(Advice).filter(
                Advice.project_id == project.project_id,
                Advice.advice_id == parsed_adv_id,
            ).first()
            if not adv:
                raise NotFoundError(f"Advice '{raw_adv}' not found in project '{raw_project_id}'")

    if public_only:
        if _is_project_deleting(db, int(project.project_id)):
            raise ConflictError(f"Project '{project.project_code}' is currently being deleted.")
        # Even when a caller supplies a valid project_id, public_only MUST strip all tenant project scope.
        return _make_public_canonical_context(int(current_user.user_id))

    sorted_docs, authz_epoch, is_deleting = compute_project_authz_state(
        db=db,
        project_id=int(project.project_id),
        actor_user_id=int(current_user.user_id),
    )
    if is_deleting:
        raise ConflictError(f"Project '{project.project_code}' is currently being deleted.")

    corpus_scope = CORPUS_PROJECT_TENANT_ONLY if tenant_only else CORPUS_PUBLIC_AND_PROJECT_TENANT
    grant_sha = compute_grant_sha256(sorted_docs)
    if not sorted_docs:
        grant_mode = "SCOPED_EMPTY"
        grant_id = ""
    elif len(sorted_docs) <= settings.RAG_MAX_INLINE_AUTHZ_DOCS:
        grant_mode = "INLINE_GRANT"
        grant_id = f"GR-{uuid.uuid4().hex[:16]}"
    else:
        grant_mode = "DETACHED_GRANT"
        grant_id = f"DGR-{project.project_id}-{current_user.user_id}-{authz_epoch}-{grant_sha[:12]}"

    return GatewayAuthzContext(
        actor_user_id=int(current_user.user_id),
        project=project,
        verified_project_id=str(project.project_id),
        corpus_scope=corpus_scope,
        authorized_doc_ids=sorted_docs,
        authorized_doc_set=frozenset(sorted_docs),
        authz_epoch=authz_epoch,
        grant_id=grant_id,
        grant_sha256=grant_sha,
        grant_mode=grant_mode,
    )


def verify_post_retrieval_authorization(
    db: Session,
    pre_ctx: GatewayAuthzContext,
    rag_payload: Dict[str, Any],
) -> Tuple[bool, Optional[str]]:
    """Barrier 3: Re-verify in PG after :8001 responds to block t0->t1->t2 deletion races."""
    if pre_ctx.project is None and not pre_ctx.verified_project_id:
        if pre_ctx.corpus_scope == CORPUS_PUBLIC_CANONICAL_ONLY:
            for list_key in ("retrieved_evidence", "citations", "provenance"):
                items = rag_payload.get(list_key) or []
                if not isinstance(items, list):
                    continue
                for item in items:
                    if not isinstance(item, dict):
                        continue
                    has_pid = item.get("project_id") is not None and str(item.get("project_id")).strip() != ""
                    has_doc = item.get("document_id") is not None and str(item.get("document_id")).strip() != ""
                    is_priv = str(item.get("corpus_source") or "").strip().upper() == "TENANT_PRIVATE"
                    if has_pid or has_doc or is_priv:
                        return False, "CROSS_TENANT_EVIDENCE_DETECTED"
        return True, None

    pid = int(pre_ctx.verified_project_id) if pre_ctx.verified_project_id else int(pre_ctx.project.project_id)
    # Expire cached SQLAlchemy objects so this read sees commits from concurrent workers
    db.expire_all()
    project = db.query(Project).filter(Project.project_id == pid).first()
    if not project or project.status in ("DISABLED", "ARCHIVED"):
        return False, "PROJECT_REVOKED"

    membership = db.query(ProjectMember).filter(
        ProjectMember.project_id == pid,
        ProjectMember.user_id == pre_ctx.actor_user_id,
        ProjectMember.member_status == "ACTIVE",
    ).first()
    if not membership:
        return False, "MEMBERSHIP_REVOKED"

    try:
        current_docs, current_epoch, is_deleting = compute_project_authz_state(
            db=db, project_id=pid, actor_user_id=pre_ctx.actor_user_id
        )
    except ValidationError:
        return False, "AUTHZ_LIMIT_EXCEEDED"

    if is_deleting:
        return False, "PROJECT_REVOKED"

    current_doc_set = set(current_docs)
    # Inspect any tenant document identifiers returned in retrieved_evidence / citations / provenance
    cited_tenant_docs = set()
    for list_key in ("retrieved_evidence", "citations", "provenance"):
        items = rag_payload.get(list_key) or []
        if not isinstance(items, list):
            continue
        for item in items:
            if not isinstance(item, dict):
                continue
            item_pid = item.get("project_id")
            item_doc = item.get("document_id")
            if item_doc:
                cited_tenant_docs.add(str(item_doc))
            elif item_pid and str(item_pid) != str(pid):
                return False, "CROSS_TENANT_EVIDENCE_DETECTED"

    if cited_tenant_docs and not cited_tenant_docs.issubset(current_doc_set):
        return False, "STALE_DOCUMENT_EVIDENCE"

    if current_epoch != pre_ctx.authz_epoch and cited_tenant_docs:
        return False, "AUTHORIZATION_STATE_CHANGED"

    return True, None


def record_revocation_tombstone_attachment(
    db: Session,
    project_id: int,
    attachment_id: int,
    actor_user_id: int,
    filename: str,
) -> int:
    """Commit Phase 1 revocation tombstone in AuditEvent before contacting :8001."""
    ev = log_audit_event(
        db=db,
        project_id=project_id,
        actor_user_id=actor_user_id,
        event_type="RAG_DOC_REVOKING",
        entity_type="ATTACHMENT",
        entity_id=attachment_id,
        event_description=f"Revoking RAG vectors for attachment '{filename}' (#{attachment_id}) in Project {project_id}",
        new_values={"attachment_id": attachment_id, "project_id": project_id, "state": "REVOKING"},
    )
    db.flush()
    return int(ev.audit_event_id)


def record_revocation_tombstone_project(
    db: Session,
    project_id: int,
    project_code: str,
    actor_user_id: int,
) -> int:
    """Commit Phase 1 project deletion tombstone with project_id=None to survive FK unlink."""
    ev = log_audit_event(
        db=db,
        project_id=None,
        actor_user_id=actor_user_id,
        event_type="RAG_PROJECT_DELETING",
        entity_type="PROJECT",
        entity_id=project_id,
        event_description=f"Purging RAG vectors prior to deleting project '{project_code}' (#{project_id})",
        new_values={"project_id": project_id, "project_code": project_code, "state": "DELETING"},
    )
    db.flush()
    return int(ev.audit_event_id)


def record_recovery_pending(
    db: Session,
    *,
    project_id_for_audit: Optional[int],
    entity_type: str,
    entity_id: int,
    actor_user_id: Optional[int],
    action: str,
    project_id_ref: int,
    fence_epoch: int,
    error_reason: str,
) -> int:
    """Record durable recovery-pending audit entry without requiring extra SQL tables."""
    ev = log_audit_event(
        db=db,
        project_id=project_id_for_audit,
        actor_user_id=actor_user_id,
        event_type="RAG_RECOVERY_PENDING",
        entity_type=entity_type,
        entity_id=entity_id,
        event_description=f"Pending RAG vector cleanup ({action}) for {entity_type} #{entity_id} in Project #{project_id_ref}",
        new_values={
            "action": action,
            "project_id": project_id_ref,
            "entity_type": entity_type,
            "entity_id": entity_id,
            "fence_epoch": fence_epoch,
            "reason": str(error_reason)[:300],
        },
    )
    db.flush()
    return int(ev.audit_event_id)


def _event_belongs_to_project(ev: AuditEvent, pid: int) -> bool:
    """Identify project affinity cleanly even after delete_project sets AuditEvent.project_id=None."""
    if ev.project_id is not None and int(ev.project_id) == pid:
        return True
    if ev.entity_type == "PROJECT" and ev.entity_id is not None and int(ev.entity_id) == pid:
        return True
    nv = ev.new_values if isinstance(ev.new_values, dict) else {}
    return str(nv.get("project_id") or "").strip() == str(pid)


def reconcile_pending_rag_revocations(db: Session, rag_client: Any) -> Dict[str, int]:
    """Safely reconcile durable RAG_RECOVERY_PENDING events with per-project locks and reactivation guards."""
    from app.security.rag_lock_manager import project_coordination_lock

    pending_events = (
        db.query(AuditEvent)
        .filter(AuditEvent.event_type == "RAG_RECOVERY_PENDING")
        .order_by(AuditEvent.audit_event_id.asc())
        .all()
    )
    resolved_initial = (
        db.query(AuditEvent)
        .filter(AuditEvent.event_type == "RAG_RECOVERY_RESOLVED")
        .all()
    )
    resolved_source_ids = {
        int((ev.new_values or {}).get("pending_audit_event_id", -1))
        for ev in resolved_initial
        if isinstance(ev.new_values, dict) and (ev.new_values or {}).get("pending_audit_event_id") is not None
    }

    reconciled = 0
    failed = 0
    superseded = 0
    blocked_mismatch = 0

    for ev in pending_events:
        pending_id = int(ev.audit_event_id)
        if pending_id in resolved_source_ids:
            continue

        meta = ev.new_values if isinstance(ev.new_values, dict) else {}
        action = str(meta.get("action") or "").strip().upper()
        pid = int(meta.get("project_id") or ev.project_id or 0)
        eid = int(meta.get("entity_id") or ev.entity_id or 0)
        epoch = max(int(meta.get("fence_epoch") or 0), pending_id)
        actor_id = f"service:recovery:{ev.actor_user_id or 0}"

        if pid <= 0 or action not in (
            "DELETE_PROJECT_VECTORS",
            "DELETE_DOC_VECTORS",
            "DEACTIVATE_DOC_VECTORS",
        ):
            continue

        with project_coordination_lock(db, pid, session_scoped=True):
            try:
                db.expire_all()

                # In-lock idempotency verification
                already_resolved = any(
                    isinstance(r.new_values, dict)
                    and r.new_values.get("pending_audit_event_id") is not None
                    and int(r.new_values.get("pending_audit_event_id")) == pending_id
                    for r in db.query(AuditEvent)
                    .filter(AuditEvent.event_type == "RAG_RECOVERY_RESOLVED")
                    .all()
                )
                if already_resolved:
                    resolved_source_ids.add(pending_id)
                    continue

                live_project = db.query(Project).filter(Project.project_id == pid).first()
                bind = db.get_bind()
                att_schema = "project_management" if bind.dialect.name == "postgresql" else None
                live_attachment = (
                    db.query(ProjectAttachment)
                    .filter(
                        ProjectAttachment.attachment_id == eid,
                        ProjectAttachment.project_id == pid,
                    )
                    .first()
                    if (eid > 0 and inspect(bind).has_table("project_attachments", schema=att_schema))
                    else None
                )

                later_events = [
                    row
                    for row in db.query(AuditEvent)
                    .filter(AuditEvent.audit_event_id > pending_id)
                    .order_by(AuditEvent.audit_event_id.asc())
                    .all()
                    if _event_belongs_to_project(row, pid)
                ]

                resolution_status: Optional[str] = None
                resolution_reason: Optional[str] = None

                if action == "DEACTIVATE_DOC_VECTORS":
                    doc_later = [
                        row
                        for row in later_events
                        if row.entity_type == "ATTACHMENT" and row.entity_id is not None and int(row.entity_id) == eid
                    ]
                    if any(row.event_type == "RAG_DOC_ACTIVATED" for row in doc_later):
                        resolution_status = "SUPERSEDED"
                        resolution_reason = "NEWER_DOC_ACTIVATION"
                    elif any(
                        row.event_type in ("RAG_DOC_REVOKING", "PROJECT_ATTACHMENT_REMOVED")
                        for row in doc_later
                    ) or any(
                        row.entity_type == "PROJECT"
                        and row.entity_id is not None
                        and int(row.entity_id) == pid
                        and row.event_type in ("RAG_PROJECT_DELETING", "PROJECT_DELETED")
                        for row in later_events
                    ):
                        resolution_status = "SUPERSEDED"
                        resolution_reason = "NEWER_DELETE_LIFECYCLE"
                    elif live_project is None or live_attachment is None:
                        resolution_status = "BLOCKED_LIVE_ENTITY_MISMATCH"
                        resolution_reason = "TARGET_ENTITY_NOT_LIVE_FOR_DEACTIVATE"
                    else:
                        rag_client.deactivate_tenant_document(
                            project_id=pid,
                            document_id=str(eid),
                            actor_user_id=actor_id,
                            fence_epoch=epoch,
                        )
                        resolution_status = "RECONCILED"

                elif action == "DELETE_DOC_VECTORS":
                    newer_doc_creation = any(
                        row.entity_type == "ATTACHMENT"
                        and row.entity_id is not None
                        and int(row.entity_id) == eid
                        and row.event_type in ("ATTACHMENT_UPLOADED", "RAG_DOC_STAGING", "RAG_DOC_ACTIVATED")
                        for row in later_events
                    )
                    if live_attachment is not None or newer_doc_creation:
                        resolution_status = "BLOCKED_LIVE_ENTITY_MISMATCH"
                        resolution_reason = "LIVE_ATTACHMENT_OR_ID_REUSE_DETECTED"
                    else:
                        rag_client.revoke_tenant_document(
                            project_id=pid,
                            document_id=str(eid),
                            actor_user_id=actor_id,
                            fence_epoch=epoch,
                        )
                        resolution_status = "RECONCILED"

                elif action == "DELETE_PROJECT_VECTORS":
                    newer_project_creation = any(
                        row.entity_type == "PROJECT"
                        and row.entity_id is not None
                        and int(row.entity_id) == pid
                        and row.event_type == "PROJECT_CREATED"
                        for row in later_events
                    )
                    if live_project is not None or newer_project_creation:
                        resolution_status = "BLOCKED_LIVE_ENTITY_MISMATCH"
                        resolution_reason = "LIVE_PROJECT_OR_ID_REUSE_DETECTED"
                    else:
                        rag_client.purge_tenant_project(
                            project_id=pid,
                            actor_user_id=actor_id,
                            fence_epoch=epoch,
                        )
                        resolution_status = "RECONCILED"

                log_audit_event(
                    db=db,
                    project_id=pid if live_project is not None else None,
                    actor_user_id=ev.actor_user_id,
                    event_type="RAG_RECOVERY_RESOLVED",
                    entity_type=ev.entity_type,
                    entity_id=ev.entity_id,
                    event_description=(
                        f"Resolved pending RAG cleanup event #{pending_id} ({action}): {resolution_status}"
                    ),
                    new_values={
                        "pending_audit_event_id": pending_id,
                        "action": action,
                        "project_id": pid,
                        "entity_id": eid,
                        "fence_epoch": epoch,
                        "resolution_status": resolution_status,
                        **({"reason": resolution_reason} if resolution_reason else {}),
                    },
                )
                db.commit()
                resolved_source_ids.add(pending_id)
                if resolution_status == "RECONCILED":
                    reconciled += 1
                elif resolution_status == "SUPERSEDED":
                    superseded += 1
                elif resolution_status == "BLOCKED_LIVE_ENTITY_MISMATCH":
                    blocked_mismatch += 1
            except Exception:
                db.rollback()
                failed += 1

    return {
        "reconciled": reconciled,
        "failed": failed,
        "superseded": superseded,
        "blocked_mismatch": blocked_mismatch,
    }
