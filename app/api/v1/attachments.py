import os
from types import SimpleNamespace
import uuid
from typing import List, Union
from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import FileResponse
from sqlalchemy.exc import OperationalError, ProgrammingError
from sqlalchemy.orm import Session
from app.core.exceptions import ConflictError, ForbiddenError, NotFoundError, ValidationError
from app.core.pdf_utils import MAX_FILE_SIZE_BYTES, compute_file_sha256, save_validated_pdf_to_temp, validate_pdf_structure
from app.db.session import get_db
from app.models.attachment import ProjectAttachment
from app.models.identity import User
from app.models.project import Project, ProjectMember
from app.schemas.attachment import AttachmentResponse
from app.security.authentication import get_current_user
from app.security.authorization import require_project_member
from app.security.rag_gateway_guard import derive_attachment_visibility
from app.security.rag_lock_manager import project_coordination_lock
from app.services.audit_service import log_audit_event
from app.services.tenant_ingestion_service import (
    derive_attachment_lifecycle_map,
    find_duplicate_project_attachment,
    ingest_project_attachment,
)

router = APIRouter(prefix="/projects/{projectId}/attachments", tags=["Project Attachments"])


def _get_upload_root() -> str:
    override = os.environ.get("FINREG_UPLOAD_DIR")
    if override and override.strip():
        root = os.path.abspath(override.strip())
    else:
        root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "uploads"))
    os.makedirs(root, exist_ok=True)
    return root


def _get_upload_dir(project_id: int) -> str:
    base_dir = os.path.join(_get_upload_root(), str(project_id))
    os.makedirs(base_dir, exist_ok=True)
    return base_dir


def _get_temp_dir() -> str:
    temp_dir = os.path.join(_get_upload_root(), "tmp")
    os.makedirs(temp_dir, exist_ok=True)
    return temp_dir


def _assert_project_writable(db: Session, project_id: int) -> Project:
    project = db.query(Project).filter(Project.project_id == project_id).first()
    if not project:
        raise NotFoundError("Project not found")
    if project.status in ("DISABLED", "ARCHIVED"):
        raise ForbiddenError(f"Project '{project.project_code}' is disabled/archived and cannot be modified.")
    return project


def _enforce_attachment_privacy(attachment: ProjectAttachment, actor_user_id: int) -> str:
    vis = derive_attachment_visibility(attachment)
    if vis == "USER_PRIVATE" and int(attachment.uploaded_by) != int(actor_user_id):
        raise ForbiddenError("You do not have permission to access another user's private document.")
    return vis


def _build_attachment_response(
    attachment: ProjectAttachment,
    *,
    activation_state: str = "NOT_YET_INDEXED",
    chunk_count: int = 0,
    document_sha256: str | None = None,
    visibility: str | None = None,
) -> AttachmentResponse:
    vis = visibility or derive_attachment_visibility(attachment)
    state = activation_state or "NOT_YET_INDEXED"
    return AttachmentResponse(
        attachment_id=attachment.attachment_id,
        project_id=attachment.project_id,
        uploaded_by=attachment.uploaded_by,
        original_filename=attachment.original_filename,
        file_size=attachment.file_size,
        content_type=attachment.content_type,
        category=attachment.category,
        created_at=attachment.created_at,
        activation_state=state,
        indexing_status=state,
        chunk_count=int(chunk_count or 0),
        document_sha256=document_sha256,
        visibility=vis,
    )


@router.post(
    "",
    response_model=AttachmentResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Upload PDF Attachment",
    description="Securely uploads, validates, stores, and indexes a PDF attachment into project-scoped RAG storage."
)
async def upload_attachment(
    projectId: Union[int, str],
    request: Request,
    membership: ProjectMember = Depends(require_project_member),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    pid = membership.project_id
    _assert_project_writable(db, pid)
    temp_dir = _get_temp_dir()
    tmp_path = None
    storage_path = None
    committed = False
    try:
        tmp_path, clean_filename, file_bytes_written, category, _ = await save_validated_pdf_to_temp(
            request=request,
            temp_dir=temp_dir,
            default_category="ADVISORY_REFERENCE",
        )
        doc_sha256 = compute_file_sha256(tmp_path)
        vis = derive_attachment_visibility(
            SimpleNamespace(category=category[:50], original_filename=clean_filename)
        )

        with project_coordination_lock(db, pid, session_scoped=True):
            db.expire_all()
            _assert_project_writable(db, pid)
            active_mem = db.query(ProjectMember).filter(
                ProjectMember.project_id == pid,
                ProjectMember.user_id == current_user.user_id,
                ProjectMember.member_status == "ACTIVE",
            ).first()
            if not active_mem:
                raise ForbiddenError("Your project membership is no longer active.")

            duplicate = find_duplicate_project_attachment(
                db,
                project_id=pid,
                doc_sha256=doc_sha256,
                visibility=vis,
                actor_user_id=current_user.user_id,
            )
            if duplicate is not None:
                raise ConflictError(
                    f"Duplicate PDF document already indexed/staged in this project as '{duplicate.original_filename}' (#{duplicate.attachment_id})."
                )

            # Atomic move to storage path outside public web root
            stored_name = f"{uuid.uuid4().hex}.pdf"
            upload_dir = _get_upload_dir(pid)
            storage_path = os.path.join(upload_dir, stored_name)
            os.replace(tmp_path, storage_path)
            tmp_path = None  # Successfully moved

            # Persist metadata in database with transactional rollback safety
            attachment = ProjectAttachment(
                project_id=pid,
                uploaded_by=current_user.user_id,
                original_filename=clean_filename,
                stored_filename=stored_name,
                file_size=file_bytes_written,
                content_type="application/pdf",
                category=category[:50],
                storage_path=storage_path
            )
            db.add(attachment)
            db.flush()

            log_audit_event(
                db=db,
                project_id=pid,
                actor_user_id=current_user.user_id,
                event_type="ATTACHMENT_UPLOADED",
                entity_type="ATTACHMENT",
                entity_id=attachment.attachment_id,
                event_description=f"PDF document '{clean_filename}' uploaded to Project {pid} by {current_user.full_name}",
                new_values={
                    "filename": clean_filename,
                    "file_size": file_bytes_written,
                    "category": category,
                    "attachment_id": attachment.attachment_id,
                    "document_sha256": doc_sha256,
                    "visibility": vis,
                }
            )
            db.commit()
            committed = True
            db.refresh(attachment)

            ingestion = ingest_project_attachment(
                db=db,
                attachment=attachment,
                actor_user_id=current_user.user_id,
                doc_sha256=doc_sha256,
            )
            db.refresh(attachment)
            response_obj = _build_attachment_response(
                attachment,
                activation_state=str(ingestion.get("activation_state") or "NOT_YET_INDEXED"),
                chunk_count=int(ingestion.get("chunk_count") or 0),
                document_sha256=str(ingestion.get("document_sha256") or doc_sha256),
                visibility=vis,
            )

    except Exception:
        db.rollback()
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except Exception:
                pass
        if not committed and storage_path and os.path.exists(storage_path):
            try:
                os.remove(storage_path)
            except Exception:
                pass
        raise

    return response_obj


@router.get(
    "",
    response_model=List[AttachmentResponse],
    status_code=status.HTTP_200_OK,
    summary="List Project Attachments",
    description="Returns all verified document attachments accessible to the caller within the authorized project."
)
def list_attachments(
    projectId: Union[int, str],
    membership: ProjectMember = Depends(require_project_member),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    pid = membership.project_id
    try:
        records = (
            db.query(ProjectAttachment)
            .filter(ProjectAttachment.project_id == pid)
            .order_by(ProjectAttachment.created_at.desc())
            .all()
        )
        lifecycle_map = derive_attachment_lifecycle_map(db, pid)
    except (ProgrammingError, OperationalError) as exc:
        db.rollback()
        if "project_attachments" in str(exc).lower():
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Project attachments storage is unavailable because database migration 002_create_project_attachments has not been applied.",
            )
        raise
    results: List[AttachmentResponse] = []
    for r in records:
        vis = derive_attachment_visibility(r)
        if vis == "USER_PRIVATE" and int(r.uploaded_by) != int(current_user.user_id):
            continue
        lc = lifecycle_map.get(int(r.attachment_id), {})
        results.append(
            _build_attachment_response(
                r,
                activation_state=str(lc.get("activation_state") or "NOT_YET_INDEXED"),
                chunk_count=int(lc.get("chunk_count") or 0),
                document_sha256=lc.get("document_sha256"),
                visibility=vis,
            )
        )
    return results


@router.get(
    "/{attachmentId}",
    status_code=status.HTTP_200_OK,
    summary="Download Project Attachment",
    description="Securely streams the requested PDF attachment after checking project membership and document privacy."
)
def download_attachment(
    projectId: Union[int, str],
    attachmentId: int,
    membership: ProjectMember = Depends(require_project_member),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    pid = membership.project_id
    attachment = db.query(ProjectAttachment).filter(
        ProjectAttachment.attachment_id == attachmentId,
        ProjectAttachment.project_id == pid
    ).first()

    if not attachment:
        raise NotFoundError("Attachment not found in this project")

    _enforce_attachment_privacy(attachment, current_user.user_id)

    if not os.path.exists(attachment.storage_path):
        raise NotFoundError("Stored file not found on disk")

    return FileResponse(
        path=attachment.storage_path,
        media_type="application/pdf",
        filename=attachment.original_filename
    )


@router.post(
    "/{attachmentId}/reindex",
    response_model=AttachmentResponse,
    status_code=status.HTTP_200_OK,
    summary="Reindex Project Attachment",
    description="Idempotently re-extracts, re-chunks, and re-stages an attachment without creating duplicate vectors."
)
def reindex_attachment(
    projectId: Union[int, str],
    attachmentId: int,
    membership: ProjectMember = Depends(require_project_member),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    pid = membership.project_id
    with project_coordination_lock(db, pid, session_scoped=True):
        db.expire_all()
        _assert_project_writable(db, pid)
        attachment = db.query(ProjectAttachment).filter(
            ProjectAttachment.attachment_id == attachmentId,
            ProjectAttachment.project_id == pid
        ).first()

        if not attachment:
            raise NotFoundError("Attachment not found in this project")

        vis = _enforce_attachment_privacy(attachment, current_user.user_id)

        if not attachment.storage_path or not os.path.exists(attachment.storage_path):
            raise NotFoundError("Stored file not found on disk")

        ingestion = ingest_project_attachment(
            db=db,
            attachment=attachment,
            actor_user_id=current_user.user_id,
        )
        return _build_attachment_response(
            attachment,
            activation_state=str(ingestion.get("activation_state") or "NOT_YET_INDEXED"),
            chunk_count=int(ingestion.get("chunk_count") or 0),
            document_sha256=ingestion.get("document_sha256"),
            visibility=vis,
        )


@router.delete(
    "/{attachmentId}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete Project Attachment",
    description="Deletes a project attachment from database and disk (UAT-DOC-01). Caller must be an active project member."
)
def delete_attachment(
    projectId: Union[int, str],
    attachmentId: int,
    membership: ProjectMember = Depends(require_project_member),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    from app.security.rag_gateway_guard import (
        record_recovery_pending,
        record_revocation_tombstone_attachment,
    )
    from app.services.rag_service import RAGServiceClient

    pid = membership.project_id
    with project_coordination_lock(db, pid, session_scoped=True):
        db.expire_all()
        _assert_project_writable(db, pid)
        active_mem = db.query(ProjectMember).filter(
            ProjectMember.project_id == pid,
            ProjectMember.user_id == current_user.user_id,
            ProjectMember.member_status == "ACTIVE",
        ).first()
        if not active_mem:
            raise ForbiddenError("Your project membership is no longer active.")

        attachment = db.query(ProjectAttachment).filter(
            ProjectAttachment.attachment_id == attachmentId,
            ProjectAttachment.project_id == pid
        ).first()

        if not attachment:
            raise NotFoundError("Attachment not found in this project")

        _enforce_attachment_privacy(attachment, current_user.user_id)

        filename = attachment.original_filename
        # Phase 1: Commit durable revocation tombstone before calling :8001
        fence_epoch = record_revocation_tombstone_attachment(
            db=db,
            project_id=pid,
            attachment_id=attachmentId,
            actor_user_id=current_user.user_id,
            filename=filename,
        )
        db.commit()

        # Phase 2: Synchronous :8001 vector revocation/deletion with durable recovery tracking on outage
        rag_client = RAGServiceClient()
        try:
            rag_client.revoke_tenant_document(
                project_id=pid,
                document_id=str(attachmentId),
                actor_user_id=current_user.user_id,
                fence_epoch=fence_epoch,
            )
        except Exception as exc:
            record_recovery_pending(
                db,
                project_id_for_audit=pid,
                entity_type="ATTACHMENT",
                entity_id=attachmentId,
                actor_user_id=current_user.user_id,
                action="DELETE_DOC_VECTORS",
                project_id_ref=pid,
                fence_epoch=fence_epoch,
                error_reason=str(exc),
            )

        # Phase 3: Remove stored PDF file & database record cleanly
        storage_path = attachment.storage_path
        db.delete(attachment)
        log_audit_event(
            db=db,
            project_id=pid,
            actor_user_id=current_user.user_id,
            event_type="PROJECT_ATTACHMENT_REMOVED",
            entity_type="ATTACHMENT",
            entity_id=attachmentId,
            event_description=f"Attachment '{filename}' removed from Project {pid} by {current_user.full_name}",
            old_values={"filename": filename, "attachment_id": attachmentId}
        )
        db.commit()

        if storage_path and os.path.exists(storage_path):
            try:
                os.remove(storage_path)
            except Exception:
                pass

    return None

