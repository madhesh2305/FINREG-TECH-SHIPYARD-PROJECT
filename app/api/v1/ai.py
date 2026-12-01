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
    return format_rag_response_for_frontend(
        raw_comp,
        query_text=f"Comparison: {payload.advisor_1.advisor_name or 'Advisor 1'} vs {payload.advisor_2.advisor_name or 'Advisor 2'}",
        project_id=project.project_id if project else None,
    )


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
        from app.security.rag_gateway_guard import _parse_numeric_advice_id
        adv_ids = [
            pid for pid in (_parse_numeric_advice_id(x) for x in payload.advisor_advice_ids[:2]) if pid is not None
        ]
        adv_records = db.query(Advice).filter(
            Advice.project_id == project.project_id,
            Advice.advice_id.in_(adv_ids)
        ).all()

        if len(adv_records) >= 2:
            a1, a2 = adv_records[0], adv_records[1]
            advisor_1 = {
                "advice_id": f"ADV-{a1.advice_id}",
                "advisor_name": f"Advisor Profile {a1.advisor_profile_id}",
                "advice_text": a1.advice_text or a1.recommendation or a1.title,
                "source_reference": a1.title,
            }
            advisor_2 = {
                "advice_id": f"ADV-{a2.advice_id}",
                "advisor_name": f"Advisor Profile {a2.advisor_profile_id}",
                "advice_text": a2.advice_text or a2.recommendation or a2.title,
                "source_reference": a2.title,
            }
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
            return format_rag_response_for_frontend(raw_comp, query_text=query_text, project_id=project.project_id)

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
    return format_rag_response_for_frontend(
        raw_response,
        query_text=query_text,
        project_id=authz_ctx.project.project_id if authz_ctx.project else None,
    )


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

    # Ensure boolean approval flags on citations, evidence chunks, and provenance
    citations = raw_response.get("citations", [])
    for c in citations:
        c["is_approved_for_rag"] = bool(c.get("is_approved_for_rag", False))

    retrieved = raw_response.get("retrieved_evidence", [])
    for ev in retrieved:
        ev["is_approved_for_rag"] = bool(ev.get("is_approved_for_rag", False))

    provenance = raw_response.get("provenance", [])
    for p in provenance:
        p["is_approved_for_rag"] = bool(p.get("is_approved_for_rag", False))

    # Relationship Types: Label complementary regulations as conflict_type: "OVERLAP"
    conflicts = raw_response.get("conflicts", [])
    for conf in conflicts:
        rel_str = str(conf.get("relationship", "")).lower()
        if "overlap" in rel_str or "complementary" in rel_str or conf.get("conflict_type") in ("COMPLEMENTARY", "COMPATIBLE", None, ""):
            conf["conflict_type"] = "OVERLAP"
        conf["is_approved_for_rag"] = bool(conf.get("is_approved_for_rag", False))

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

    # Metadata count synchronization per spec
    meta = raw_response.get("metadata", {}) or {}
    meta["retrieved_count"] = len(retrieved)
    meta["approved_evidence_count"] = sum(1 for ev in retrieved if ev.get("is_approved_for_rag") is True)
    meta["citation_count"] = len(citations)
    meta["conflict_count"] = len(conflicts)

    # DEF-27: If no approved resource found, or evidence gap exists, route to human verification
    is_gap_or_unapproved = (
        meta["approved_evidence_count"] == 0
        or result["status"] in ("INSUFFICIENT_EVIDENCE", "OUT_OF_SCOPE")
        or not result["grounded"]
        or (result.get("gap") and result["gap"].get("is_gap"))
    )

    if is_gap_or_unapproved:
        meta["requires_human_review"] = True
        result["human_verification_required"] = True
        result["user_message"] = "Insufficient approved evidence — human verification required."

        # Persist human verification task ONLY inside an authorized active project (never Project 1 fallback!)
        if project is not None:
            from app.security.rag_lock_manager import project_coordination_lock

            target_project_id = project.project_id
            with project_coordination_lock(db, target_project_id):
                db.expire_all()
                still_exists = (
                    db.query(Project.project_id)
                    .filter(Project.project_id == target_project_id)
                    .first()
                )
                ok, reason = verify_post_retrieval_authorization(db, authz_ctx, raw_response)
                if not ok or still_exists is None:
                    _raise_for_post_authz_failure(reason or "PROJECT_REVOKED")

                existing_gap = (
                    db.query(ConflictGap)
                    .filter(
                        ConflictGap.project_id == target_project_id,
                        ConflictGap.title.ilike(f"%{query_text[:40]}%"),
                        ConflictGap.review_status.in_(["OPEN", "UNDER_REVIEW"])
                    )
                    .first()
                )

                if not existing_gap:
                    analysis = AIAnalysis(
                        project_id=target_project_id,
                        analysis_type="RAG_VERIFICATION_ROUTING",
                        prompt_text=query_text,
                        output_summary="Insufficient approved evidence found; routed to human compliance verification.",
                        model_name="finreg-rag-engine",
                        analysis_status="COMPLETED"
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
                        review_status="OPEN"
                    )
                    db.add(gap)
                    db.commit()
                    db.refresh(gap)
                    existing_gap = gap
                else:
                    existing_gap.updated_at = datetime.now(timezone.utc)
                    db.commit()

                result["human_review_task"] = {
                    "conflict_gap_id": existing_gap.conflict_gap_id,
                    "issue_type": existing_gap.issue_type,
                    "title": existing_gap.title,
                    "description": existing_gap.description,
                    "review_status": existing_gap.review_status,
                    "severity": existing_gap.severity,
                    "project_id": str(target_project_id),
                    "created_at": existing_gap.created_at.isoformat()
                }
        else:
            result["human_review_task"] = None
    else:
        meta["requires_human_review"] = meta.get("requires_human_review", False)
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
    raw_comp["decision"] = None

    # 3. Approval flags on citations & provenance
    for c in raw_comp.get("citations", []):
        c["is_approved_for_rag"] = bool(c.get("is_approved_for_rag", False))
    for p in raw_comp.get("provenance", []):
        p["is_approved_for_rag"] = bool(p.get("is_approved_for_rag", False))

    # 4. Complementary regulations labeled as conflict_type: "OVERLAP"
    for r in raw_comp.get("relationships", []):
        rel_str = str(r.get("relationship", "")).lower()
        if "overlap" in rel_str or "complementary" in rel_str or r.get("conflict_type") in ("COMPLEMENTARY", "COMPATIBLE", None, ""):
            r["conflict_type"] = "OVERLAP"
        r["is_approved_for_rag"] = bool(r.get("is_approved_for_rag", False))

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

    # 6. Ensure UI-formatted conflicts and findings for seamless frontend rendering
    formatted = format_rag_response_for_frontend(
        raw_comp,
        query_text=f"Comparison: {adv_1_dict.get('advisor_name', 'Advisor 1')} vs {adv_2_dict.get('advisor_name', 'Advisor 2')}",
        project_id=project.project_id if project else None,
    )
    raw_comp["conflicts"] = formatted.get("conflicts", [])
    raw_comp["findings"] = formatted.get("findings", [])
    raw_comp["metadata"] = formatted.get("metadata", {})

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
