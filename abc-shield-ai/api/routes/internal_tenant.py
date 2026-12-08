"""Internal tenant lifecycle endpoints for ABC Shield AI/RAG microservice."""

from __future__ import annotations

import json
import logging
from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.encoders import jsonable_encoder
from pydantic import BaseModel, ConfigDict, Field, StrictInt, ValidationError, field_validator

from api.dependencies import (
    get_purge_fence_registry,
    get_tenant_vector_store,
    require_internal_signed_purge_auth,
)
from rag.retrieval.vector_store import ChromaVectorStore
from rag.security.internal_auth import CORPUS_PROJECT_TENANT_ONLY, InternalAuthContext
from rag.security.purge_fence import (
    PurgeFenceError,
    PurgeFenceRegistry,
    StalePurgeFenceError,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/internal/v1", tags=["Internal Tenant Lifecycle"])


class TenantProjectPurgeRequest(BaseModel):
    """Strict signed request payload for idempotent tenant project vector purge."""

    model_config = ConfigDict(extra="forbid")

    project_id: str = Field(
        ...,
        min_length=1,
        max_length=64,
        description="Verified tenant/project identifier to purge from isolated tenant ChromaDB.",
    )
    fence_epoch: StrictInt = Field(
        ...,
        ge=0,
        description="Monotonic backend authorization/purge fence epoch (>= 0).",
    )

    @field_validator("project_id")
    @classmethod
    def validate_project_id(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("project_id must be a non-empty string.")
        if len(cleaned) > 64:
            raise ValueError("project_id must not exceed 64 characters.")
        return cleaned


class TenantProjectPurgeResponse(BaseModel):
    """Confirmed response contract for tenant project purge."""

    status: str = Field("PROJECT_PURGED", description="Purge completion status")
    project_id: str = Field(..., description="Purged project identifier")
    chunks_deleted: int = Field(..., ge=0, description="Actual tenant vector count deleted")
    fence_epoch: int = Field(..., ge=0, description="Registered purge fence epoch")


@router.post(
    "/tenant/projects/purge",
    response_model=TenantProjectPurgeResponse,
    status_code=status.HTTP_200_OK,
    summary="Idempotently purge tenant-private vectors for a deleted project",
    description=(
        "Backend-only internal lifecycle endpoint authenticated via the Main Backend "
        "signed-request HMAC-SHA256 protocol. Registers a monotonic purge fence and deletes "
        "only vectors matching project_id from the isolated tenant ChromaDB collection while "
        "protecting canonical/public regulatory collections and preserving HRQ audit records."
    ),
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                "application/json": {
                    "schema": TenantProjectPurgeRequest.model_json_schema(),
                }
            },
        }
    },
    responses={
        200: {"description": "Project vectors purged (or already absent) and fence registered.", "model": TenantProjectPurgeResponse},
        401: {"description": "Missing credentials, expired timestamp, or replayed nonce."},
        403: {"description": "Invalid HMAC signature, body digest mismatch, scope mismatch, or verified project mismatch."},
        409: {"description": "Stale authorization or purge fence conflict (STALE_AUTHORIZATION_EPOCH)."},
        422: {"description": "Strict payload validation error."},
        500: {"description": "Internal vector store or fence registry failure."},
    },
)
async def purge_tenant_project(
    request: Request,
    auth_ctx: InternalAuthContext = Depends(require_internal_signed_purge_auth),
    tenant_store: ChromaVectorStore = Depends(get_tenant_vector_store),
    fence_registry: PurgeFenceRegistry = Depends(get_purge_fence_registry),
) -> TenantProjectPurgeResponse:
    """Register project purge fence and delete tenant-scoped vectors for project_id."""
    raw_body = await request.body()
    try:
        parsed_body = json.loads(raw_body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Request body must be valid UTF-8 JSON.",
        )

    try:
        payload = TenantProjectPurgeRequest.model_validate(parsed_body)
    except ValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=jsonable_encoder(exc.errors(include_url=False)),
        )

    clean_pid = payload.project_id

    if auth_ctx.corpus_scope != CORPUS_PROJECT_TENANT_ONLY:
        logger.warning(
            "Rejected purge for project_id='%s': invalid corpus scope '%s'",
            clean_pid,
            auth_ctx.corpus_scope,
        )
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Purge requires X-Corpus-Scope '{CORPUS_PROJECT_TENANT_ONLY}'.",
        )

    if not auth_ctx.verified_project_id or auth_ctx.verified_project_id != clean_pid:
        logger.warning(
            "Rejected purge: verified project mismatch (header='%s', body='%s', user='%s')",
            auth_ctx.verified_project_id,
            clean_pid,
            auth_ctx.verified_user_id,
        )
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Verified project ID header does not match purge request project_id.",
        )

    if auth_ctx.nonce != "dev-bypass" and auth_ctx.project_authz_epoch != payload.fence_epoch:
        logger.warning(
            "Rejected purge for project_id='%s': header authz epoch (%d) != payload fence_epoch (%d)",
            clean_pid,
            auth_ctx.project_authz_epoch,
            payload.fence_epoch,
        )
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"STALE_AUTHORIZATION_EPOCH: Header X-Project-Authz-Epoch ({auth_ctx.project_authz_epoch}) "
                f"does not match request fence_epoch ({payload.fence_epoch})."
            ),
        )

    project_lock = fence_registry.get_project_lock(clean_pid)
    with project_lock:
        try:
            fence_registry.ensure_epoch_not_stale(clean_pid, payload.fence_epoch)
        except StalePurgeFenceError as exc:
            logger.warning("Rejected stale purge fence for project_id='%s': %s", clean_pid, exc)
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=str(exc),
            )
        except PurgeFenceError as exc:
            logger.exception("Purge fence lookup failed for project_id='%s': %s", clean_pid, exc)
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Failed to query purge fence registry.",
            )

        try:
            deleted_count = tenant_store.delete_by_project_id(clean_pid)
        except PermissionError as exc:
            logger.error("Protected collection violation blocked during purge of '%s': %s", clean_pid, exc)
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Tenant store misconfigured against protected collection.",
            )
        except Exception as exc:
            logger.exception("Tenant vector deletion failed for project_id='%s': %s", clean_pid, exc)
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Failed to delete tenant project vectors.",
            )

        try:
            registered_epoch = fence_registry.register_purge_fence(
                project_id=clean_pid,
                fence_epoch=payload.fence_epoch,
                verified_user_id=auth_ctx.verified_user_id,
                chunks_deleted=deleted_count,
            )
        except StalePurgeFenceError as exc:
            logger.warning("Concurrent stale purge fence for project_id='%s': %s", clean_pid, exc)
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=str(exc),
            )
        except PurgeFenceError as exc:
            logger.exception("Purge fence registration failed for project_id='%s': %s", clean_pid, exc)
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Failed to register project purge fence.",
            )

    logger.info(
        "Completed project purge (project_id=%s, chunks_deleted=%d, fence_epoch=%d, actor=%s)",
        clean_pid,
        deleted_count,
        registered_epoch,
        auth_ctx.verified_user_id,
    )
    return TenantProjectPurgeResponse(
        status="PROJECT_PURGED",
        project_id=clean_pid,
        chunks_deleted=deleted_count,
        fence_epoch=registered_epoch,
    )
