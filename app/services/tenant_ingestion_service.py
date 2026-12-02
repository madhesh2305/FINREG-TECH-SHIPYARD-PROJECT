"""Secure project-scoped PDF extraction, chunking, deduplication, and ChromaDB staging/activation orchestration."""

from __future__ import annotations

import logging
import os
import re
from typing import Any, Dict, List, Optional

import pypdf
from sqlalchemy.orm import Session

from app.core.exceptions import ConflictError, ForbiddenError, NotFoundError
from app.core.pdf_utils import compute_file_sha256
from app.models.attachment import ProjectAttachment
from app.models.audit import AuditEvent
from app.models.project import Project, ProjectMember
from app.security.rag_gateway_guard import (
    derive_attachment_visibility,
    record_recovery_pending,
)
from app.security.rag_lock_manager import project_coordination_lock
from app.services.audit_service import log_audit_event
from app.services.rag_service import RAGServiceClient, get_rag_service_client

logger = logging.getLogger(__name__)

MAX_EXTRACTED_CHARS = 1_500_000
MAX_CHUNK_CHARS = 800
CHUNK_OVERLAP_CHARS = 100
MAX_CHUNKS_PER_DOCUMENT = 500

_LIFECYCLE_AUDIT_EVENTS = (
    "ATTACHMENT_UPLOADED",
    "RAG_DOC_STAGING",
    "RAG_DOC_ACTIVATED",
    "RAG_DOC_REVOKING",
    "RAG_DOC_DEACTIVATED",
    "RAG_RECOVERY_PENDING",
    "RAG_RECOVERY_RESOLVED",
    "PROJECT_ATTACHMENT_REMOVED",
)


def _normalize_extracted_page_text(raw: str) -> str:
    """Clean extracted PDF page text while preserving paragraph structure."""
    if not raw:
        return ""
    cleaned = raw.replace("\x00", " ").replace("\r\n", "\n").replace("\r", "\n")
    out_lines: List[str] = []
    prev_blank = False
    for raw_ln in cleaned.split("\n"):
        ln = re.sub(r"[ \t]+", " ", raw_ln).strip()
        if not ln:
            if not prev_blank and out_lines:
                out_lines.append("")
            prev_blank = True
        else:
            out_lines.append(ln)
            prev_blank = False
    return "\n".join(out_lines).strip()


def _split_long_segment(segment: str, max_chars: int = MAX_CHUNK_CHARS, overlap_chars: int = CHUNK_OVERLAP_CHARS) -> List[str]:
    clean = segment.strip()
    if len(clean) <= max_chars:
        return [clean] if clean else []

    pieces: List[str] = []
    step_overlap = max(0, min(overlap_chars, max_chars // 4))
    start = 0
    n = len(clean)
    while start < n:
        end = min(n, start + max_chars)
        if end < n:
            cut = clean.rfind(" ", start + (max_chars // 2), end)
            if cut > start:
                end = cut
        piece = clean[start:end].strip()
        if piece:
            pieces.append(piece)
        if end >= n:
            break
        next_start = max(start + 1, end - step_overlap)
        if 0 < next_start < n and clean[next_start - 1] != " ":
            ws = clean.find(" ", next_start)
            if ws != -1 and ws < end:
                next_start = ws + 1
        start = next_start
    return pieces


def split_text_for_tenant_rag(
    text: str,
    max_chars: int = MAX_CHUNK_CHARS,
    overlap_chars: int = CHUNK_OVERLAP_CHARS,
) -> List[str]:
    """Deterministically split normalized document text along paragraph/sentence boundaries."""
    clean = (text or "").strip()
    if not clean:
        return []
    if len(clean) <= max_chars:
        return [clean]

    paragraphs = [p.strip() for p in clean.split("\n\n") if p.strip()]
    if len(paragraphs) > 1 and all(len(p) <= max_chars for p in paragraphs):
        return paragraphs

    sentences = re.split(r"(?<=[.!?])\s+", clean)
    chunks: List[str] = []
    cur: List[str] = []
    cur_len = 0

    for sent in sentences:
        s = sent.strip()
        if not s:
            continue
        if len(s) > max_chars:
            if cur:
                chunks.append(" ".join(cur))
                cur = []
                cur_len = 0
            chunks.extend(_split_long_segment(s, max_chars=max_chars, overlap_chars=overlap_chars))
            continue

        if cur_len + len(s) > max_chars and cur:
            chunks.append(" ".join(cur))
            cur = [s]
            cur_len = len(s)
        else:
            cur.append(s)
            cur_len += len(s) + 1

    if cur:
        chunks.append(" ".join(cur))
    return chunks if chunks else _split_long_segment(clean, max_chars=max_chars, overlap_chars=overlap_chars)


def extract_pdf_page_chunks(file_path: str, filename: str) -> List[Dict[str, Any]]:
    """Safely extract, normalize, and chunk PDF text page by page using pypdf."""
    reader = pypdf.PdfReader(file_path, strict=False)
    total_chars = 0
    raw_chunks: List[Dict[str, Any]] = []

    for page_idx, page in enumerate(reader.pages):
        page_num = page_idx + 1
        extracted = _normalize_extracted_page_text(page.extract_text() or "")
        if not extracted:
            continue

        total_chars += len(extracted)
        if total_chars > MAX_EXTRACTED_CHARS:
            remaining = max(0, MAX_EXTRACTED_CHARS - (total_chars - len(extracted)))
            if remaining == 0:
                break
            extracted = extracted[:remaining].strip()

        page_pieces = split_text_for_tenant_rag(extracted)
        for sub_idx, piece in enumerate(page_pieces, 1):
            raw_chunks.append({
                "chunk_id": f"P{page_num:03d}-C{sub_idx:03d}",
                "text": piece,
                "section_article": f"Page {page_num}" if len(page_pieces) == 1 else f"Page {page_num} · Chunk {sub_idx}",
                "title": f"{filename} (Page {page_num})",
                "page_number": page_num,
            })
            if len(raw_chunks) >= MAX_CHUNKS_PER_DOCUMENT:
                break
        if len(raw_chunks) >= MAX_CHUNKS_PER_DOCUMENT:
            break

    total_chunks = len(raw_chunks)
    for idx, ch in enumerate(raw_chunks):
        ch["chunk_index"] = idx
        ch["total_chunks"] = total_chunks
    return raw_chunks


def derive_attachment_lifecycle_map(db: Session, project_id: int) -> Dict[int, Dict[str, Any]]:
    """Replay append-only AuditEvent history to determine each attachment's verified lifecycle state."""
    events = (
        db.query(AuditEvent)
        .filter(
            AuditEvent.project_id == project_id,
            AuditEvent.entity_type == "ATTACHMENT",
            AuditEvent.event_type.in_(_LIFECYCLE_AUDIT_EVENTS),
        )
        .order_by(AuditEvent.audit_event_id.asc())
        .all()
    )

    state_map: Dict[int, Dict[str, Any]] = {}
    for ev in events:
        if ev.entity_id is None:
            continue
        eid = int(ev.entity_id)
        entry = state_map.setdefault(
            eid,
            {
                "activation_state": "NOT_YET_INDEXED",
                "chunk_count": 0,
                "document_sha256": None,
                "fence_epoch": 0,
            },
        )
        nv = ev.new_values if isinstance(ev.new_values, dict) else {}
        if nv.get("document_sha256"):
            entry["document_sha256"] = str(nv["document_sha256"]).lower()
        entry["fence_epoch"] = max(int(entry.get("fence_epoch") or 0), int(ev.audit_event_id))

        etype = ev.event_type
        if etype == "ATTACHMENT_UPLOADED":
            entry["activation_state"] = "NOT_YET_INDEXED"
            entry["chunk_count"] = 0
        elif etype == "RAG_DOC_STAGING":
            entry["activation_state"] = "STAGING"
        elif etype == "RAG_DOC_ACTIVATED":
            entry["activation_state"] = "ACTIVE"
            entry["chunk_count"] = int(nv.get("chunk_count") or entry.get("chunk_count") or 0)
        elif etype == "RAG_DOC_REVOKING":
            entry["activation_state"] = "REVOKED"
            entry["chunk_count"] = 0
        elif etype == "RAG_DOC_DEACTIVATED":
            raw_state = str(nv.get("state") or "RECOVERY_PENDING").strip().upper()
            entry["activation_state"] = raw_state if raw_state in ("NOT_YET_INDEXED", "RECOVERY_PENDING", "FAILED", "REVOKED") else "RECOVERY_PENDING"
            entry["chunk_count"] = 0
        elif etype == "RAG_RECOVERY_PENDING":
            entry["activation_state"] = "RECOVERY_PENDING"
            entry["chunk_count"] = 0
        elif etype == "PROJECT_ATTACHMENT_REMOVED":
            entry["activation_state"] = "REVOKED"
            entry["chunk_count"] = 0

    return state_map


def find_duplicate_project_attachment(
    db: Session,
    *,
    project_id: int,
    doc_sha256: str,
    visibility: str,
    actor_user_id: int,
) -> Optional[ProjectAttachment]:
    """Detect whether identical PDF content is already active or staging within the same visibility boundary."""
    norm_sha = (doc_sha256 or "").strip().lower()
    if not norm_sha:
        return None
    lifecycle_map = derive_attachment_lifecycle_map(db, project_id)
    attachments = (
        db.query(ProjectAttachment)
        .filter(ProjectAttachment.project_id == project_id)
        .order_by(ProjectAttachment.attachment_id.asc())
        .all()
    )
    for att in attachments:
        att_vis = derive_attachment_visibility(att)
        if att_vis != visibility:
            continue
        if att_vis == "USER_PRIVATE" and int(att.uploaded_by) != int(actor_user_id):
            continue
        lc = lifecycle_map.get(int(att.attachment_id), {})
        if lc.get("document_sha256") == norm_sha and lc.get("activation_state") in ("ACTIVE", "STAGING"):
            return att
    return None


def _resolve_project_jurisdiction(db: Session, project_id: int) -> Optional[str]:
    proj = db.query(Project).filter(Project.project_id == project_id).first()
    if proj and getattr(proj, "profile", None) and proj.profile.jurisdiction:
        return str(proj.profile.jurisdiction).strip()[:100]
    return None


def ingest_project_attachment(
    db: Session,
    *,
    attachment: ProjectAttachment,
    actor_user_id: int,
    doc_sha256: Optional[str] = None,
    rag_client: Optional[RAGServiceClient] = None,
) -> Dict[str, Any]:
    """Execute fail-closed STAGING -> vector index -> ACTIVE ingestion inside session-scoped project lock."""
    pid = int(attachment.project_id)
    aid = int(attachment.attachment_id)
    client = rag_client or get_rag_service_client()

    with project_coordination_lock(db, pid, session_scoped=True):
        # 0. Re-read live DB/file state inside lock before staging to prevent delete/deactivate/reindex races
        db.expire_all()
        live_project = db.query(Project).filter(Project.project_id == pid).first()
        if not live_project:
            raise NotFoundError("Project not found or concurrently deleted.")
        if live_project.status in ("DISABLED", "ARCHIVED"):
            raise ForbiddenError(
                f"Project '{live_project.project_code}' is {live_project.status.lower()} and cannot ingest documents."
            )

        live_member = (
            db.query(ProjectMember)
            .filter(
                ProjectMember.project_id == pid,
                ProjectMember.user_id == int(actor_user_id),
                ProjectMember.member_status == "ACTIVE",
            )
            .first()
        )
        if not live_member:
            raise ForbiddenError("Your project membership is no longer active.")

        live_att = (
            db.query(ProjectAttachment)
            .filter(
                ProjectAttachment.attachment_id == aid,
                ProjectAttachment.project_id == pid,
            )
            .first()
        )
        if not live_att:
            raise NotFoundError("Attachment was concurrently deleted and cannot be ingested.")

        vis = derive_attachment_visibility(live_att)
        if vis == "USER_PRIVATE" and int(live_att.uploaded_by) != int(actor_user_id):
            raise ForbiddenError("You do not have permission to index another user's private document.")

        lifecycle_map = derive_attachment_lifecycle_map(db, pid)
        if lifecycle_map.get(aid, {}).get("activation_state") == "REVOKED":
            raise NotFoundError("Attachment has been revoked and cannot be re-staged.")

        latest_proj_created = (
            db.query(AuditEvent.audit_event_id)
            .filter(
                AuditEvent.entity_type == "PROJECT",
                AuditEvent.entity_id == pid,
                AuditEvent.event_type == "PROJECT_CREATED",
            )
            .order_by(AuditEvent.audit_event_id.desc())
            .first()
        )
        min_proj_ev_id = int(latest_proj_created[0]) if latest_proj_created else 0
        deleting_tombstone = (
            db.query(AuditEvent.audit_event_id)
            .filter(
                AuditEvent.entity_type == "PROJECT",
                AuditEvent.entity_id == pid,
                AuditEvent.audit_event_id > min_proj_ev_id,
                AuditEvent.event_type.in_(("RAG_PROJECT_DELETING", "PROJECT_DELETED")),
            )
            .first()
        )
        if deleting_tombstone is not None:
            raise ConflictError(f"Project '{live_project.project_code}' is being deleted.")

        if not live_att.storage_path or not os.path.isfile(live_att.storage_path):
            raise NotFoundError("Stored PDF file no longer exists on disk.")

        actual_sha = compute_file_sha256(live_att.storage_path).strip().lower()
        expected_sha = (doc_sha256 or "").strip().lower()
        if expected_sha and actual_sha != expected_sha:
            raise ConflictError("Stored PDF content changed unexpectedly before ingestion.")
        sha = actual_sha
        created_iso = live_att.created_at.isoformat() if live_att.created_at else None

        # 1. Commit STAGING state BEFORE any vector operation (hidden from retrieval)
        staging_ev = log_audit_event(
            db=db,
            project_id=pid,
            actor_user_id=actor_user_id,
            event_type="RAG_DOC_STAGING",
            entity_type="ATTACHMENT",
            entity_id=aid,
            event_description=f"Staging PDF attachment '{live_att.original_filename}' (#{aid}) for Project {pid}",
            new_values={
                "attachment_id": aid,
                "project_id": pid,
                "owner_user_id": int(live_att.uploaded_by),
                "visibility": vis,
                "category": live_att.category,
                "document_sha256": sha,
                "state": "STAGING",
            },
        )
        db.flush()
        fence_epoch = int(staging_ev.audit_event_id)
        db.commit()

        # 2. Extract and chunk text safely
        try:
            chunks = extract_pdf_page_chunks(live_att.storage_path, live_att.original_filename)
        except Exception as exc:
            logger.warning("PDF extraction failed for attachment #%s in project %s: %s", aid, pid, exc)
            log_audit_event(
                db=db,
                project_id=pid,
                actor_user_id=actor_user_id,
                event_type="RAG_DOC_DEACTIVATED",
                entity_type="ATTACHMENT",
                entity_id=aid,
                event_description=f"PDF extraction failed for '{live_att.original_filename}' (#{aid})",
                new_values={
                    "attachment_id": aid,
                    "project_id": pid,
                    "document_sha256": sha,
                    "state": "FAILED",
                    "reason": str(exc)[:250],
                },
            )
            db.commit()
            return {"activation_state": "FAILED", "chunk_count": 0, "document_sha256": sha, "error": str(exc)}

        if not chunks:
            log_audit_event(
                db=db,
                project_id=pid,
                actor_user_id=actor_user_id,
                event_type="RAG_DOC_DEACTIVATED",
                entity_type="ATTACHMENT",
                entity_id=aid,
                event_description=f"No extractable text found in '{live_att.original_filename}' (#{aid}); left unindexed",
                new_values={
                    "attachment_id": aid,
                    "project_id": pid,
                    "document_sha256": sha,
                    "state": "NOT_YET_INDEXED",
                    "reason": "NO_EXTRACTABLE_TEXT",
                },
            )
            db.commit()
            return {"activation_state": "NOT_YET_INDEXED", "chunk_count": 0, "document_sha256": sha}

        proj_jurisdiction = _resolve_project_jurisdiction(db, pid)

        # 3. Stage vectors -> Activate vectors -> Commit RAG_DOC_ACTIVATED
        try:
            client.stage_tenant_document(
                project_id=pid,
                document_id=str(aid),
                document_owner_id=str(live_att.uploaded_by),
                actor_user_id=str(actor_user_id),
                visibility=vis,
                fence_epoch=fence_epoch,
                document_sha256=sha,
                filename=live_att.original_filename,
                chunks=chunks,
                category=live_att.category,
                project_jurisdiction=proj_jurisdiction,
                created_at=created_iso,
            )
            act_res = client.activate_tenant_document(
                project_id=pid,
                document_id=str(aid),
                actor_user_id=str(actor_user_id),
                fence_epoch=fence_epoch,
            )
            updated_count = int(act_res.get("chunks_updated") or 0)
            if act_res.get("status") != "ACTIVE" or updated_count <= 0:
                raise ConflictError(f"Tenant document activation did not confirm active chunks ({act_res}).")

            log_audit_event(
                db=db,
                project_id=pid,
                actor_user_id=actor_user_id,
                event_type="RAG_DOC_ACTIVATED",
                entity_type="ATTACHMENT",
                entity_id=aid,
                event_description=f"Activated {updated_count} RAG chunks for '{live_att.original_filename}' (#{aid})",
                new_values={
                    "attachment_id": aid,
                    "project_id": pid,
                    "owner_user_id": int(live_att.uploaded_by),
                    "visibility": vis,
                    "document_sha256": sha,
                    "chunk_count": updated_count,
                    "fence_epoch": fence_epoch,
                    "state": "ACTIVE",
                },
            )
            db.commit()
            return {"activation_state": "ACTIVE", "chunk_count": updated_count, "document_sha256": sha}
        except Exception as exc:
            logger.warning("Tenant RAG ingestion/activation failed for attachment #%s in project %s: %s", aid, pid, exc)
            deact_ev = log_audit_event(
                db=db,
                project_id=pid,
                actor_user_id=actor_user_id,
                event_type="RAG_DOC_DEACTIVATED",
                entity_type="ATTACHMENT",
                entity_id=aid,
                event_description=f"Deactivated partial RAG ingestion for '{live_att.original_filename}' (#{aid})",
                new_values={
                    "attachment_id": aid,
                    "project_id": pid,
                    "document_sha256": sha,
                    "fence_epoch": fence_epoch,
                    "state": "RECOVERY_PENDING",
                    "reason": str(exc)[:250],
                },
            )
            db.flush()
            deact_epoch = max(fence_epoch, int(deact_ev.audit_event_id))
            try:
                client.deactivate_tenant_document(
                    project_id=pid,
                    document_id=str(aid),
                    actor_user_id=str(actor_user_id),
                    fence_epoch=deact_epoch,
                )
            except Exception as cleanup_exc:
                record_recovery_pending(
                    db,
                    project_id_for_audit=pid,
                    entity_type="ATTACHMENT",
                    entity_id=aid,
                    actor_user_id=actor_user_id,
                    action="DEACTIVATE_DOC_VECTORS",
                    project_id_ref=pid,
                    fence_epoch=deact_epoch,
                    error_reason=str(cleanup_exc),
                )
            db.commit()
            return {"activation_state": "RECOVERY_PENDING", "chunk_count": 0, "document_sha256": sha, "error": str(exc)}
