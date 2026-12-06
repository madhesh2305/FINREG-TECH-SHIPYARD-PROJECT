"""Service layer for the curated Trusted Tools directory and project-scoped tool associations."""

from __future__ import annotations

from copy import deepcopy
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple
from sqlalchemy.orm import Session, joinedload

from app.core.exceptions import ConflictError, ForbiddenError, NotFoundError, ValidationError
from app.models.audit import AuditEvent
from app.models.project import Project
from app.models.identity import User
from app.schemas.tool import (
    DIRECTORY_DISCLAIMER,
    DirectoryToolResponse,
    ProjectToolCreate,
    ProjectToolDeleteResponse,
    ProjectToolResponse,
    ProjectToolUpdate,
    validate_tool_slug,
)
from app.security.rag_lock_manager import project_coordination_lock
from app.services.audit_service import log_audit_event

PROJECT_TOOL_ENTITY_TYPE = "PROJECT_TOOL"
EVENT_TOOL_ADDED = "PROJECT_TOOL_ADDED"
EVENT_TOOL_UPDATED = "PROJECT_TOOL_UPDATED"
EVENT_TOOL_REMOVED = "PROJECT_TOOL_REMOVED"

_CURATED_TOOLS: Tuple[Dict[str, Any], ...] = (
    {
        "id": "tool-complyadvantage",
        "tool_id": "tool-complyadvantage",
        "name": "ComplyAdvantage",
        "provider": "ComplyAdvantage Ltd",
        "category": "KYC & Screening",
        "short_description": "Real-time AML data, PEPs, sanctions, and adverse media screening engine.",
        "full_description": (
            "Cloud-native financial crime risk engine providing automated real-time screening against "
            "global sanction lists, Politically Exposed Persons (PEPs), and continuously updated "
            "adverse media sources."
        ),
        "use_cases": [
            "Automated PEP and sanctions screening",
            "Continuous adverse media monitoring",
            "Customer Due Diligence (CDD) evidence capture",
        ],
        "jurisdictions": ["UK FCA", "EU AMLD", "Global"],
        "official_url": "https://complyadvantage.com",
        "source_reference": "Official Provider Product Documentation & Developer Portal",
        "last_checked_date": "10 November 2026",
        "review_status": "Reviewed for listing",
        "limitations_notes": (
            "Applicability must be verified for the specific entity tier. Does not replace statutory "
            "Money Laundering Reporting Officer (MLRO) signoff or internal suspicious activity "
            "reporting obligations."
        ),
        "connection_type": "directory_only",
        "version_license_notes": "Enterprise SaaS API / Periodic List Refresh",
        "disclaimer": DIRECTORY_DISCLAIMER,
    },
    {
        "id": "tool-fenergo",
        "tool_id": "tool-fenergo",
        "name": "Fenergo Client Lifecycle Management",
        "provider": "Fenergo Group",
        "category": "Client Lifecycle & CDD",
        "short_description": "Institutional onboarding, KYC document verification, and lifecycle orchestration.",
        "full_description": (
            "Enterprise client lifecycle management platform engineered for institutional digital "
            "client onboarding, counterparty due diligence, and regulatory compliance workflows "
            "across multiple jurisdictions."
        ),
        "use_cases": [
            "Institutional client onboarding & risk categorization",
            "Ultimate Beneficial Owner (UBO) identification",
            "Periodic KYC remediation & refresh workflows",
        ],
        "jurisdictions": ["UK FCA", "PRA", "EU AMLD"],
        "official_url": "https://fenergo.com",
        "source_reference": "Provider Architecture Guide & RegTech Whitepaper",
        "last_checked_date": "08 November 2026",
        "review_status": "Reviewed for listing",
        "limitations_notes": (
            "Requires custom corporate policy mapping. Suitability for retail-only fintechs must "
            "be evaluated against operational configuration requirements."
        ),
        "connection_type": "directory_only",
        "version_license_notes": "Enterprise Multi-Tenant SaaS",
        "disclaimer": DIRECTORY_DISCLAIMER,
    },
    {
        "id": "tool-chainalysis",
        "tool_id": "tool-chainalysis",
        "name": "Chainalysis KYT (Know Your Transaction)",
        "provider": "Chainalysis Inc",
        "category": "Crypto & Blockchain Compliance",
        "short_description": "Real-time blockchain transaction monitoring and risk scoring for digital assets.",
        "full_description": (
            "High-volume cryptocurrency compliance solution that identifies high-risk transaction "
            "patterns, darknet activity, and sanctioned wallet addresses across major blockchains."
        ),
        "use_cases": [
            "Real-time on-chain transaction surveillance",
            "Sanctioned crypto address detection",
            "Travel Rule compliance evidence and tracking",
        ],
        "jurisdictions": ["UK FCA", "EU AMLD", "Global"],
        "official_url": "https://chainalysis.com",
        "source_reference": "Chainalysis Compliance Documentation & API Specs",
        "last_checked_date": "09 November 2026",
        "review_status": "Reviewed for listing",
        "limitations_notes": (
            "Specialized for cryptoasset transactions. Must be supplemented with traditional fiat "
            "monitoring solutions for hybrid payment rails."
        ),
        "connection_type": "directory_only",
        "version_license_notes": "Cloud API Service Tier 1",
        "disclaimer": DIRECTORY_DISCLAIMER,
    },
    {
        "id": "tool-napier",
        "tool_id": "tool-napier",
        "name": "Napier AI AML & Monitoring",
        "provider": "Napier Technologies",
        "category": "Transaction Monitoring",
        "short_description": "AI-enhanced anti-money laundering and transaction monitoring engine with rule builder.",
        "full_description": (
            "Modern financial crime compliance platform combining rule-based heuristics with machine "
            "learning algorithms to detect complex structuring, smurfing, and unusual account behavior."
        ),
        "use_cases": [
            "High-throughput transaction monitoring",
            "False positive reduction engine",
            "Custom compliance rule authoring",
        ],
        "jurisdictions": ["UK FCA", "PRA", "Global"],
        "official_url": "https://napier.ai",
        "source_reference": "Napier AI Platform Release Notes & Review Pack",
        "last_checked_date": "05 November 2026",
        "review_status": "Reviewed for listing",
        "limitations_notes": (
            "Machine learning models require baseline behavioral data for anomaly calibration. "
            "Thresholds must be audited periodically."
        ),
        "connection_type": "directory_only",
        "version_license_notes": "Annual SaaS Subscription",
        "disclaimer": DIRECTORY_DISCLAIMER,
    },
    {
        "id": "tool-trulioo",
        "tool_id": "tool-trulioo",
        "name": "Trulioo Global Identity Verification",
        "provider": "Trulioo Information Services Inc",
        "category": "KYC & Screening",
        "short_description": "Global identity verification covering individuals and business entities across 195+ countries.",
        "full_description": (
            "Electronic identity verification (eIDV) gateway providing document verification, "
            "biometric facial matching, and official government registry cross-checks."
        ),
        "use_cases": [
            "Biometric ID document verification",
            "Global eIDV registry cross-matching",
            "Business entity verification (KYB)",
        ],
        "jurisdictions": ["UK FCA", "EU AMLD", "Global"],
        "official_url": "https://trulioo.com",
        "source_reference": "Trulioo Developer Center & Identity Verification Guide",
        "last_checked_date": "02 November 2026",
        "review_status": "Reviewed for listing",
        "limitations_notes": (
            "Document coverage varies by sovereign territory. Electronic cross-checks depend on "
            "registry availability."
        ),
        "connection_type": "directory_only",
        "version_license_notes": "Per-Verification API Gateway",
        "disclaimer": DIRECTORY_DISCLAIMER,
    },
    {
        "id": "tool-elliptic",
        "tool_id": "tool-elliptic",
        "name": "Elliptic Navigator",
        "provider": "Elliptic Enterprises Ltd",
        "category": "Crypto & Blockchain Compliance",
        "short_description": "Cryptocurrency AML risk management and transaction screening for virtual assets.",
        "full_description": (
            "Real-time risk detection for digital asset deposits and withdrawals, pinpointing exposure "
            "to sanctioned counterparties, ransomware, and illicit entities."
        ),
        "use_cases": [
            "Virtual asset wallet screening",
            "Counterparty risk scoring",
            "Audit trail export for regulatory inspections",
        ],
        "jurisdictions": ["UK FCA", "EU AMLD"],
        "official_url": "https://elliptic.co",
        "source_reference": "Elliptic Risk Management Suite Documentation",
        "last_checked_date": "28 October 2026",
        "review_status": "Pending review",
        "limitations_notes": (
            "Catalogue record is currently pending re-verification for updated 2026 Travel Rule "
            "protocol specifications."
        ),
        "connection_type": "directory_only",
        "version_license_notes": "API & Web Portal Access",
        "disclaimer": DIRECTORY_DISCLAIMER,
    },
    {
        "id": "tool-wolterskluwer",
        "tool_id": "tool-wolterskluwer",
        "name": "Wolters Kluwer OneSumX",
        "provider": "Wolters Kluwer N.V.",
        "category": "Regulatory Reporting & Risk",
        "short_description": "Regulatory reporting, capital adequacy calculations, and stress testing.",
        "full_description": (
            "Enterprise regulatory reporting framework supporting automated returns for the PRA, FCA "
            "Gabriel/RegData systems, and European Banking Authority (EBA) taxonomy."
        ),
        "use_cases": [
            "Automated FCA/PRA RegData return generation",
            "Capital adequacy and liquidity reporting",
            "Regulatory taxonomy validation",
        ],
        "jurisdictions": ["UK FCA", "PRA", "EU AMLD"],
        "official_url": "https://wolterskluwer.com",
        "source_reference": "Wolters Kluwer Regulatory Solutions Datasheet",
        "last_checked_date": "15 September 2026",
        "review_status": "Needs update",
        "limitations_notes": (
            "Taxonomy updates for upcoming PRA rules must be verified with vendor support prior "
            "to implementation."
        ),
        "connection_type": "directory_only",
        "version_license_notes": "Enterprise Hosted Cloud",
        "disclaimer": DIRECTORY_DISCLAIMER,
    },
    {
        "id": "tool-hummingbird",
        "tool_id": "tool-hummingbird",
        "name": "Hummingbird Compliance Workflow",
        "provider": "Hummingbird RegTech Inc",
        "category": "Transaction Monitoring",
        "short_description": "Case management and investigation platform for SAR filings and compliance teams.",
        "full_description": (
            "Modern investigation and Suspicious Activity Report (SAR) orchestration software designed "
            "to simplify collaborative case management and regulatory reporting."
        ),
        "use_cases": [
            "SAR / STR filing automation",
            "Financial crime investigation case management",
            "Evidence and audit collation",
        ],
        "jurisdictions": ["UK FCA", "Global"],
        "official_url": "https://hummingbird.co",
        "source_reference": "Hummingbird Product Documentation & Review Pack",
        "last_checked_date": "01 November 2026",
        "review_status": "Reviewed for listing",
        "limitations_notes": (
            "Operates as an investigation case management overlay. Does not produce raw transaction "
            "detection signals directly."
        ),
        "connection_type": "directory_only",
        "version_license_notes": "Cloud Team Subscription",
        "disclaimer": DIRECTORY_DISCLAIMER,
    },
)

_CURATED_TOOLS_BY_ID: Dict[str, Dict[str, Any]] = {t["id"]: t for t in _CURATED_TOOLS}

_IGNORED_FILTER_VALUES = {"", "all", "all categories", "all jurisdictions", "all review statuses"}


def _get_validated_tool_dict(tool_id: str) -> Dict[str, Any]:
    try:
        clean_id = validate_tool_slug(tool_id)
    except ValueError as exc:
        raise ValidationError(str(exc)) from exc

    tool = _CURATED_TOOLS_BY_ID.get(clean_id)
    if not tool:
        raise NotFoundError(f"Tool '{clean_id}' not found in the curated directory.")
    return deepcopy(tool)


def _normalize_filter(value: Optional[str]) -> Optional[str]:
    if not value:
        return None
    cleaned = value.strip()
    if cleaned.lower() in _IGNORED_FILTER_VALUES:
        return None
    return cleaned


def list_directory_tools(
    search: Optional[str] = None,
    category: Optional[str] = None,
    jurisdiction: Optional[str] = None,
    review_status: Optional[str] = None,
) -> List[DirectoryToolResponse]:
    """Return curated directory tools matching optional filters."""
    norm_search = (search or "").strip().lower()
    norm_category = _normalize_filter(category)
    norm_jurisdiction = _normalize_filter(jurisdiction)
    norm_status = _normalize_filter(review_status)

    results: List[DirectoryToolResponse] = []
    for raw_tool in _CURATED_TOOLS:
        if norm_category and raw_tool["category"].lower() != norm_category.lower():
            continue
        if norm_jurisdiction and not any(
            j.lower() == norm_jurisdiction.lower() for j in raw_tool["jurisdictions"]
        ):
            continue
        if norm_status and raw_tool["review_status"].lower() != norm_status.lower():
            continue
        if norm_search:
            haystack = " ".join(
                [
                    raw_tool["name"],
                    raw_tool["provider"],
                    raw_tool["category"],
                    raw_tool["short_description"],
                    raw_tool["full_description"],
                    " ".join(raw_tool["use_cases"]),
                ]
            ).lower()
            if norm_search not in haystack:
                continue
        results.append(DirectoryToolResponse(**deepcopy(raw_tool)))
    return results


def get_directory_tool(tool_id: str) -> DirectoryToolResponse:
    """Return a single curated directory tool by canonical slug ID."""
    return DirectoryToolResponse(**_get_validated_tool_dict(tool_id))


def _get_project_or_404(db: Session, project_id: int) -> Project:
    project = db.query(Project).filter(Project.project_id == project_id).first()
    if not project:
        raise NotFoundError(f"Project {project_id} not found")
    return project


def _assert_project_writable(project: Project) -> None:
    if project.status in ("DISABLED", "ARCHIVED"):
        raise ForbiddenError(
            f"Project '{project.project_code}' is disabled/archived and cannot modify recorded tools."
        )


def _derive_project_tools_state(db: Session, project_id: int) -> Dict[str, Dict[str, Any]]:
    """
    Reconstruct active project tool associations from immutable audit_events.

    Events are replayed in audit_event_id order from the latest PROJECT_CREATED
    event (if present) for the project so zero additional schema migrations are needed.
    """
    latest_created_event = (
        db.query(AuditEvent.audit_event_id)
        .filter(
            AuditEvent.project_id == project_id,
            AuditEvent.event_type == "PROJECT_CREATED",
        )
        .order_by(AuditEvent.audit_event_id.desc())
        .first()
    )
    min_event_id = latest_created_event[0] if latest_created_event else 0

    events = (
        db.query(AuditEvent)
        .options(joinedload(AuditEvent.actor))
        .filter(
            AuditEvent.project_id == project_id,
            AuditEvent.entity_type == PROJECT_TOOL_ENTITY_TYPE,
            AuditEvent.audit_event_id >= min_event_id,
        )
        .order_by(AuditEvent.audit_event_id.asc())
        .all()
    )

    state: Dict[str, Dict[str, Any]] = {}
    for ev in events:
        nv = ev.new_values if isinstance(ev.new_values, dict) else {}
        ov = ev.old_values if isinstance(ev.old_values, dict) else {}
        tid = nv.get("tool_id") or ov.get("tool_id")
        if not tid:
            continue

        actor_email = ev.actor.email if ev.actor else None
        actor_name = ev.actor.full_name if ev.actor else None

        if ev.event_type == EVENT_TOOL_ADDED:
            state[tid] = {
                "tool_id": tid,
                "usage_status": nv.get("usage_status") or "USED",
                "notes": nv.get("notes"),
                "added_by_user_id": ev.actor_user_id,
                "added_by": actor_email,
                "added_by_name": actor_name,
                "added_at": ev.created_at,
                "updated_by_user_id": ev.actor_user_id,
                "updated_by": actor_email,
                "updated_at": ev.created_at,
            }
        elif ev.event_type == EVENT_TOOL_UPDATED and tid in state:
            entry = state[tid]
            if "usage_status" in nv and nv["usage_status"] in ("USED", "CONSIDERED"):
                entry["usage_status"] = nv["usage_status"]
            if "notes" in nv:
                entry["notes"] = nv["notes"]
            entry["updated_by_user_id"] = ev.actor_user_id
            entry["updated_by"] = actor_email
            entry["updated_at"] = ev.created_at
        elif ev.event_type == EVENT_TOOL_REMOVED:
            state.pop(tid, None)

    return state


def _build_project_tool_response(
    project: Project,
    tool_dict: Dict[str, Any],
    entry: Dict[str, Any],
) -> ProjectToolResponse:
    return ProjectToolResponse(
        **tool_dict,
        project_id=project.project_id,
        project_code=project.project_code,
        usage_status=entry["usage_status"],
        notes=entry["notes"],
        added_by_user_id=entry["added_by_user_id"],
        added_by=entry["added_by"],
        added_by_name=entry["added_by_name"],
        added_at=entry["added_at"],
        updated_by_user_id=entry["updated_by_user_id"],
        updated_by=entry["updated_by"],
        updated_at=entry["updated_at"],
    )


def _sort_key_added_at(entry: Dict[str, Any]) -> Tuple[int, str]:
    added_at = entry.get("added_at")
    if isinstance(added_at, datetime):
        return (1, added_at.isoformat())
    return (0, entry.get("tool_id", ""))


def list_project_tools(db: Session, project_id: int) -> List[ProjectToolResponse]:
    """List all curated tools recorded against a project."""
    project = _get_project_or_404(db, project_id)
    state = _derive_project_tools_state(db, project.project_id)

    ordered_entries = sorted(state.values(), key=_sort_key_added_at, reverse=True)
    responses: List[ProjectToolResponse] = []
    for entry in ordered_entries:
        raw_tool = _CURATED_TOOLS_BY_ID.get(entry["tool_id"])
        if not raw_tool:
            continue
        responses.append(_build_project_tool_response(project, deepcopy(raw_tool), entry))
    return responses


def add_project_tool(
    db: Session,
    project_id: int,
    payload: ProjectToolCreate,
    actor: User,
) -> ProjectToolResponse:
    """Record a curated directory tool as used or considered for a project."""
    project = _get_project_or_404(db, project_id)
    _assert_project_writable(project)

    tool_dict = _get_validated_tool_dict(payload.tool_id)
    if str(tool_dict.get("review_status", "")).strip().lower() == "archived":
        raise ValidationError(
            f"Tool '{tool_dict['name']}' is archived and cannot be added to a project."
        )

    with project_coordination_lock(db, project.project_id):
        state = _derive_project_tools_state(db, project.project_id)
        if tool_dict["id"] in state:
            raise ConflictError(
                f"Tool '{tool_dict['name']}' is already recorded for project '{project.project_code}'."
            )

        event = log_audit_event(
            db=db,
            project_id=project.project_id,
            actor_user_id=actor.user_id,
            event_type=EVENT_TOOL_ADDED,
            entity_type=PROJECT_TOOL_ENTITY_TYPE,
            entity_id=None,
            event_description=(
                f"Added directory tool '{tool_dict['name']}' ({tool_dict['id']}) to "
                f"project '{project.project_code}' [{payload.usage_status}]"
            ),
            old_values=None,
            new_values={
                "project_code": project.project_code,
                "tool_id": tool_dict["id"],
                "tool_name": tool_dict["name"],
                "provider": tool_dict["provider"],
                "category": tool_dict["category"],
                "usage_status": payload.usage_status,
                "notes": payload.notes,
                "connection_type": tool_dict["connection_type"],
            },
        )
        db.commit()
        db.refresh(event)

    entry = {
        "tool_id": tool_dict["id"],
        "usage_status": payload.usage_status,
        "notes": payload.notes,
        "added_by_user_id": actor.user_id,
        "added_by": actor.email,
        "added_by_name": actor.full_name,
        "added_at": event.created_at,
        "updated_by_user_id": actor.user_id,
        "updated_by": actor.email,
        "updated_at": event.created_at,
    }
    return _build_project_tool_response(project, tool_dict, entry)


def update_project_tool(
    db: Session,
    project_id: int,
    tool_id: str,
    payload: ProjectToolUpdate,
    actor: User,
) -> ProjectToolResponse:
    """Update usage_status or notes on an existing project tool association."""
    project = _get_project_or_404(db, project_id)
    _assert_project_writable(project)

    tool_dict = _get_validated_tool_dict(tool_id)

    with project_coordination_lock(db, project.project_id):
        state = _derive_project_tools_state(db, project.project_id)
        current = state.get(tool_dict["id"])
        if not current:
            raise NotFoundError(
                f"Tool '{tool_dict['id']}' is not recorded for project '{project.project_code}'."
            )

        next_status = (
            payload.usage_status
            if "usage_status" in payload.model_fields_set
            else current["usage_status"]
        )
        next_notes = payload.notes if "notes" in payload.model_fields_set else current["notes"]

        event = log_audit_event(
            db=db,
            project_id=project.project_id,
            actor_user_id=actor.user_id,
            event_type=EVENT_TOOL_UPDATED,
            entity_type=PROJECT_TOOL_ENTITY_TYPE,
            entity_id=None,
            event_description=(
                f"Updated directory tool '{tool_dict['name']}' ({tool_dict['id']}) on "
                f"project '{project.project_code}'"
            ),
            old_values={
                "project_code": project.project_code,
                "tool_id": tool_dict["id"],
                "tool_name": tool_dict["name"],
                "usage_status": current["usage_status"],
                "notes": current["notes"],
            },
            new_values={
                "project_code": project.project_code,
                "tool_id": tool_dict["id"],
                "tool_name": tool_dict["name"],
                "usage_status": next_status,
                "notes": next_notes,
            },
        )
        db.commit()
        db.refresh(event)

    updated_entry = {
        **current,
        "usage_status": next_status,
        "notes": next_notes,
        "updated_by_user_id": actor.user_id,
        "updated_by": actor.email,
        "updated_at": event.created_at,
    }
    return _build_project_tool_response(project, tool_dict, updated_entry)


def remove_project_tool(
    db: Session,
    project_id: int,
    tool_id: str,
    actor: User,
) -> ProjectToolDeleteResponse:
    """Remove a recorded tool association from a project and write an audit entry."""
    project = _get_project_or_404(db, project_id)
    _assert_project_writable(project)

    tool_dict = _get_validated_tool_dict(tool_id)

    with project_coordination_lock(db, project.project_id):
        state = _derive_project_tools_state(db, project.project_id)
        current = state.get(tool_dict["id"])
        if not current:
            raise NotFoundError(
                f"Tool '{tool_dict['id']}' is not recorded for project '{project.project_code}'."
            )

        log_audit_event(
            db=db,
            project_id=project.project_id,
            actor_user_id=actor.user_id,
            event_type=EVENT_TOOL_REMOVED,
            entity_type=PROJECT_TOOL_ENTITY_TYPE,
            entity_id=None,
            event_description=(
                f"Removed directory tool '{tool_dict['name']}' ({tool_dict['id']}) from "
                f"project '{project.project_code}'"
            ),
            old_values={
                "project_code": project.project_code,
                "tool_id": tool_dict["id"],
                "tool_name": tool_dict["name"],
                "usage_status": current["usage_status"],
                "notes": current["notes"],
            },
            new_values={
                "project_code": project.project_code,
                "tool_id": tool_dict["id"],
                "tool_name": tool_dict["name"],
                "removed": True,
            },
        )
        db.commit()

    return ProjectToolDeleteResponse(
        success=True,
        project_id=project.project_id,
        project_code=project.project_code,
        tool_id=tool_dict["id"],
        tool_name=tool_dict["name"],
        message=f"Tool '{tool_dict['name']}' removed from project '{project.project_code}'.",
    )
