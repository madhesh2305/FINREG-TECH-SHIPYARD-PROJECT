import os
import uuid
from typing import List, Union
from fastapi import APIRouter, Depends, Request, status
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session
from app.core.exceptions import NotFoundError, ValidationError, ForbiddenError
from app.core.pdf_utils import MAX_FILE_SIZE_BYTES, save_validated_pdf_to_temp, validate_pdf_structure
from app.db.session import get_db
from app.models.attachment import ProjectAttachment
from app.models.identity import User
from app.models.project import ProjectMember
from app.schemas.attachment import AttachmentResponse
from app.security.authentication import get_current_user
from app.security.authorization import require_project_member
from app.services.audit_service import log_audit_event

router = APIRouter(prefix="/projects/{projectId}/attachments", tags=["Project Attachments"])

def _get_upload_dir(project_id: int) -> str:
    base_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "uploads", str(project_id)))
    os.makedirs(base_dir, exist_ok=True)
    return base_dir

def _get_temp_dir() -> str:
    temp_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "uploads", "tmp"))
    os.makedirs(temp_dir, exist_ok=True)
    return temp_dir

@router.post(
    "",
    response_model=AttachmentResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Upload PDF Attachment",
    description="Securely uploads and validates a PDF attachment with bounded streaming, structural pypdf verification, and project-level authorization."
)
async def upload_attachment(
    projectId: Union[int, str],
    request: Request,
    membership: ProjectMember = Depends(require_project_member),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    pid = membership.project_id
    temp_dir = _get_temp_dir()
    tmp_path = None
    try:
        tmp_path, clean_filename, file_bytes_written, category, _ = await save_validated_pdf_to_temp(
            request=request,
            temp_dir=temp_dir,
            default_category="ADVISORY_REFERENCE",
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
                "attachment_id": attachment.attachment_id
            }
        )
        db.commit()
        db.refresh(attachment)

    except Exception:
        db.rollback()
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except Exception:
                pass
        raise

    return AttachmentResponse(
        attachment_id=attachment.attachment_id,
        project_id=attachment.project_id,
        uploaded_by=attachment.uploaded_by,
        original_filename=attachment.original_filename,
        file_size=attachment.file_size,
        content_type=attachment.content_type,
        category=attachment.category,
        created_at=attachment.created_at
    )

@router.get(
    "",
    response_model=List[AttachmentResponse],
    status_code=status.HTTP_200_OK,
    summary="List Project Attachments",
    description="Returns all verified document attachments linked to the authorized project."
)
def list_attachments(
    projectId: Union[int, str],
    membership: ProjectMember = Depends(require_project_member),
    db: Session = Depends(get_db)
):
    pid = membership.project_id
    records = db.query(ProjectAttachment).filter(ProjectAttachment.project_id == pid).order_by(ProjectAttachment.created_at.desc()).all()
    return [
        AttachmentResponse(
            attachment_id=r.attachment_id,
            project_id=r.project_id,
            uploaded_by=r.uploaded_by,
            original_filename=r.original_filename,
            file_size=r.file_size,
            content_type=r.content_type,
            category=r.category,
            created_at=r.created_at
        )
        for r in records
    ]

@router.get(
    "/{attachmentId}",
    status_code=status.HTTP_200_OK,
    summary="Download Project Attachment",
    description="Securely streams the requested PDF attachment after checking project membership."
)
def download_attachment(
    projectId: Union[int, str],
    attachmentId: int,
    membership: ProjectMember = Depends(require_project_member),
    db: Session = Depends(get_db)
):
    pid = membership.project_id
    attachment = db.query(ProjectAttachment).filter(
        ProjectAttachment.attachment_id == attachmentId,
        ProjectAttachment.project_id == pid
    ).first()

    if not attachment:
        raise NotFoundError("Attachment not found in this project")

    if not os.path.exists(attachment.storage_path):
        raise NotFoundError("Stored file not found on disk")

    return FileResponse(
        path=attachment.storage_path,
        media_type="application/pdf",
        filename=attachment.original_filename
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
    from app.security.rag_lock_manager import project_coordination_lock
    from app.services.rag_service import RAGServiceClient

    pid = membership.project_id
    with project_coordination_lock(db, pid):
        attachment = db.query(ProjectAttachment).filter(
            ProjectAttachment.attachment_id == attachmentId,
            ProjectAttachment.project_id == pid
        ).first()

        if not attachment:
            raise NotFoundError("Attachment not found in this project")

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

