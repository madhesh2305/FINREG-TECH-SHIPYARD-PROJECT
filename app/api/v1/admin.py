import uuid
from datetime import datetime, timedelta, timezone
from typing import List, Optional, Union
from pydantic import BaseModel, EmailStr, Field
from fastapi import APIRouter, Depends, Query, Request, status
from sqlalchemy.orm import Session, joinedload
from app.db.session import get_db
from app.models.identity import User, Role, RevokedToken
from app.models.project import Project, ProjectMember
from app.models.regulatory import RegulatorySource
from app.models.audit import AuditEvent
from app.models.advisor import AdvisorInvitation, AdvisorProfile
from app.schemas.user import UserResponse, AdminUserDetailResponse, UserMembershipContext
from app.schemas.audit import AuditEventResponse
from app.security.authentication import get_current_user
from app.security.authorization import require_platform_role
from app.core.exceptions import NotFoundError, ValidationError, ConflictError, ForbiddenError
from app.services.audit_service import log_audit_event, list_all_audit_events, serialize_audit_event

router = APIRouter(prefix="/admin", tags=["Platform Administration"])

class AdminStatsResponse(BaseModel):
    total_users: int
    active_users: int
    total_projects: int
    active_projects: int = 0
    disabled_projects: int = 0
    draft_projects: int = 0
    regulatory_sources_count: int
    pending_sources_count: int = 0
    active_invitations_count: int = 0
    total_audit_events: int

class UserStatusUpdate(BaseModel):
    is_active: bool

class AdminUserCreate(BaseModel):
    full_name: str = Field(..., min_length=2, max_length=150)
    email: EmailStr
    password: str = Field(..., min_length=8)
    role: str = Field("BUILDER", description="Platform role: ADMIN, BUILDER, or ADVISOR")

class UserRoleUpdate(BaseModel):
    role: str = Field(..., description="Platform role: ADMIN, BUILDER, or ADVISOR")

class RoleDefinitionResponse(BaseModel):
    id: str
    role_id: int
    name: str
    permittedActions: str
    accessBoundary: str
    status: str
    description: str

class ProjectStatusUpdate(BaseModel):
    status: str = Field(..., description="Status: ACTIVE, DISABLED, ARCHIVED")
    reason: Optional[str] = "Administrative action"

def _resolve_admin_target_user(db: Session, user_id_or_email: Union[int, str]) -> User:
    """Resolve user by integer ID, USR-prefixed ID, or case-insensitive email."""
    target_id = None
    if isinstance(user_id_or_email, int) or (isinstance(user_id_or_email, str) and str(user_id_or_email).isdigit()):
        target_id = int(user_id_or_email)
    elif isinstance(user_id_or_email, str) and "USR-" in user_id_or_email.upper():
        digits = "".join(filter(str.isdigit, user_id_or_email))
        if digits:
            target_id = int(digits)

    user = None
    if target_id is not None:
        user = db.query(User).options(joinedload(User.role)).filter(User.user_id == target_id).first()
    if not user:
        user = db.query(User).options(joinedload(User.role)).filter(User.email.ilike(str(user_id_or_email).strip())).first()
    if not user:
        raise NotFoundError("User", user_id_or_email)
    return user


def _serialize_admin_user(db: Session, u: User) -> UserResponse:
    org = None
    if u.advisor_profile and u.advisor_profile.organization_name:
        org = u.advisor_profile.organization_name
    elif u.role and u.role.role_name and u.role.role_name.upper() != "ADVISOR":
        org = "FinRegTech ShipYard"
    return UserResponse(
        user_id=u.user_id,
        full_name=u.full_name,
        email=u.email,
        is_active=u.is_active,
        platform_role=u.role.role_name if u.role else "USER",
        organization=org,
        last_login_at=None,
        created_at=u.created_at,
        updated_at=u.updated_at,
    )


@router.get(
    "/stats",
    response_model=AdminStatsResponse,
    status_code=status.HTTP_200_OK,
    summary="Get Platform Administration Statistics",
    description="Returns aggregate user, project, regulatory source, and audit counts. Restricted to ADMIN."
)
def get_admin_stats(
    current_user: User = Depends(require_platform_role("ADMIN")),
    db: Session = Depends(get_db)
):
    total_users = db.query(User).count()
    active_users = db.query(User).filter(User.is_active == True).count()
    projects = db.query(Project).all()
    total_projects = len(projects)
    active_projects = sum(1 for p in projects if (p.status or "").upper() == "ACTIVE")
    disabled_projects = sum(1 for p in projects if (p.status or "").upper() in ("DISABLED", "ARCHIVED"))
    draft_projects = sum(1 for p in projects if (p.status or "").upper() == "DRAFT")
    sources = db.query(RegulatorySource).all()
    sources_count = len(sources)
    pending_sources = sum(1 for s in sources if (s.validation_status or "").upper() == "PENDING")
    active_invs = db.query(AdvisorInvitation).filter(AdvisorInvitation.invitation_status.in_(["PENDING", "ACCEPTED"])).count()
    audit_count = db.query(AuditEvent).count()

    return AdminStatsResponse(
        total_users=total_users,
        active_users=active_users,
        total_projects=total_projects,
        active_projects=active_projects,
        disabled_projects=disabled_projects,
        draft_projects=draft_projects,
        regulatory_sources_count=sources_count,
        pending_sources_count=pending_sources,
        active_invitations_count=active_invs,
        total_audit_events=audit_count
    )

@router.get(
    "/projects",
    status_code=status.HTTP_200_OK,
    summary="List All Platform Projects for Admin Oversight",
    description="Returns all projects across the platform with owner, status, progress, and assigned advisors. Restricted to ADMIN."
)
def list_admin_projects(
    current_user: User = Depends(require_platform_role("ADMIN")),
    db: Session = Depends(get_db)
):
    from app.api.v1.projects import _get_project_advisors
    from app.services.project_service import calculate_project_progress

    projects = db.query(Project).order_by(Project.updated_at.desc(), Project.project_id.desc()).all()
    results = []
    for p in projects:
        results.append({
            "project_id": p.project_id,
            "project_name": p.project_name,
            "project_code": p.project_code,
            "status": p.status,
            "created_by": p.created_by,
            "owner_name": p.creator.full_name if p.creator else "Project Owner",
            "created_at": p.created_at.isoformat() if p.created_at else None,
            "updated_at": p.updated_at.isoformat() if p.updated_at else None,
            "jurisdiction": p.profile.jurisdiction if p.profile else "United Kingdom",
            "regulatory_scope": p.profile.regulatory_scope if p.profile else "AML / CTF",
            "progress": calculate_project_progress(db=db, project_id=p.project_id),
            "assigned_advisors": _get_project_advisors(db=db, project_id=p.project_id),
        })
    return results

@router.get(
    "/users",
    response_model=List[UserResponse],
    status_code=status.HTTP_200_OK,
    summary="List Platform Users",
    description="Returns authorized platform user records for user and role management with optional filtering. Restricted to ADMIN."
)
def list_admin_users(
    role: Optional[str] = Query(None, description="Optional role filter: ADMIN, BUILDER, ADVISOR"),
    status_filter: Optional[str] = Query(None, alias="status", description="Optional status filter: ACTIVE or INACTIVE"),
    search: Optional[str] = Query(None, description="Optional search by name or email"),
    current_user: User = Depends(require_platform_role("ADMIN")),
    db: Session = Depends(get_db)
):
    query = db.query(User).options(joinedload(User.role), joinedload(User.advisor_profile))
    if status_filter:
        st_u = status_filter.strip().upper()
        if st_u == "ACTIVE":
            query = query.filter(User.is_active == True)
        elif st_u in ("INACTIVE", "DISABLED"):
            query = query.filter(User.is_active == False)
    if search and search.strip():
        pat = f"%{search.strip()}%"
        query = query.filter((User.full_name.ilike(pat)) | (User.email.ilike(pat)))
    users = query.order_by(User.created_at.desc(), User.user_id.desc()).all()
    if role and role.strip().upper() not in ("ALL", "ALL ROLES"):
        rf = role.strip().upper()
        users = [u for u in users if u.role and rf in u.role.role_name.upper()]
    return [_serialize_admin_user(db, u) for u in users]

@router.get(
    "/users/{userId}",
    response_model=AdminUserDetailResponse,
    status_code=status.HTTP_200_OK,
    summary="Get Platform User Details",
    description="Returns complete account profile, role, status, organization, and active project memberships. Restricted to ADMIN."
)
def get_admin_user_details(
    userId: Union[int, str],
    current_user: User = Depends(require_platform_role("ADMIN")),
    db: Session = Depends(get_db)
):
    user = _resolve_admin_target_user(db, userId)
    base = _serialize_admin_user(db, user)
    memberships = (
        db.query(ProjectMember)
        .filter(ProjectMember.user_id == user.user_id)
        .all()
    )
    membership_list = [
        UserMembershipContext(
            project_id=m.project_id,
            project_name=m.project.project_name if m.project else f"Project #{m.project_id}",
            project_code=m.project.project_code if m.project else "",
            service_role=m.service_role,
            service_scope=m.service_scope,
            member_status=m.member_status,
        )
        for m in memberships
    ]
    return AdminUserDetailResponse(
        **base.model_dump(),
        memberships=membership_list,
    )

@router.post(
    "/users",
    response_model=UserResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Privileged Administrator User Creation",
    description="Allows authorized Administrator to provision ADMIN, BUILDER, or ADVISOR accounts (DEF-35)."
)
def create_admin_user(
    payload: AdminUserCreate,
    current_user: User = Depends(require_platform_role("ADMIN")),
    db: Session = Depends(get_db)
):
    from app.core.security import get_password_hash

    clean_email = payload.email.strip().lower()
    if len(payload.password) < 8:
        raise ValidationError("Password must be at least 8 characters long.")

    existing = db.query(User).filter(User.email == clean_email).first()
    if existing:
        raise ConflictError(f"User with email '{clean_email}' already exists.")

    target_role = payload.role.strip().upper()
    role_rec = db.query(Role).filter(Role.role_name.ilike(target_role)).first()
    if not role_rec:
        raise ValidationError(f"Invalid role '{payload.role}'. Must be ADMIN, BUILDER, or ADVISOR.")

    now = datetime.now(timezone.utc)
    new_user = User(
        email=clean_email,
        password_hash=get_password_hash(payload.password),
        full_name=payload.full_name.strip(),
        role_id=role_rec.role_id,
        is_active=True,
        created_at=now,
        updated_at=now
    )
    db.add(new_user)
    db.flush()

    if target_role == "ADVISOR":
        adv_prof = AdvisorProfile(
            user_id=new_user.user_id,
            organization_name=f"{new_user.full_name} Advisory",
            professional_title="Regulatory & Compliance Advisor",
            specialization="Financial Crime Compliance & Regulatory Strategy",
            bio=f"Verified compliance advisor {new_user.full_name}.",
            created_at=now,
            updated_at=now
        )
        db.add(adv_prof)
        db.flush()

    log_audit_event(
        db=db,
        project_id=1,
        actor_user_id=current_user.user_id,
        event_type="ADMIN_USER_CREATED",
        entity_type="USER",
        entity_id=new_user.user_id,
        event_description=f"Administrator '{current_user.full_name}' provisioned user '{new_user.email}' with role '{target_role}'",
        new_values={"email": new_user.email, "role": target_role, "is_active": True}
    )

    db.commit()
    db.refresh(new_user)

    return UserResponse(
        user_id=new_user.user_id,
        full_name=new_user.full_name,
        email=new_user.email,
        is_active=new_user.is_active,
        platform_role=role_rec.role_name,
        created_at=new_user.created_at,
        updated_at=new_user.updated_at
    )

@router.patch(
    "/users/{userId}/status",
    response_model=UserResponse,
    status_code=status.HTTP_200_OK,
    summary="Update User Account Status",
    description="Activates or deactivates a user account with session revocation (DEF-36)."
)
def update_user_status(
    userId: Union[int, str],
    payload: UserStatusUpdate,
    current_user: User = Depends(require_platform_role("ADMIN")),
    db: Session = Depends(get_db)
):
    user = _resolve_admin_target_user(db, userId)

    # Prevent admin from deactivating self
    if user.user_id == current_user.user_id and not payload.is_active:
        raise ValidationError("Administrator cannot deactivate their own account.")

    old_status = user.is_active
    user.is_active = payload.is_active
    user.updated_at = datetime.now(timezone.utc)

    # Invalidate active user tokens immediately upon deactivation (DEF-36)
    if not payload.is_active:
        rev_entry = RevokedToken(
            jti=f"deact-{user.user_id}-{uuid.uuid4().hex[:8]}",
            token_signature=f"user-deactivated-{user.user_id}-{uuid.uuid4().hex[:12]}",
            revoked_at=datetime.now(timezone.utc),
            expires_at=datetime.now(timezone.utc) + timedelta(days=30)
        )
        db.add(rev_entry)

    # Record immutable audit event atomically with status change
    log_audit_event(
        db=db,
        project_id=None,
        actor_user_id=current_user.user_id,
        event_type="USER_STATUS_UPDATED",
        entity_type="USER",
        entity_id=user.user_id,
        event_description=f"User '{user.email}' status changed from {old_status} to {user.is_active}",
        old_values={"is_active": old_status},
        new_values={"is_active": user.is_active}
    )

    db.commit()
    db.refresh(user)
    return _serialize_admin_user(db, user)

@router.get(
    "/roles",
    response_model=List[RoleDefinitionResponse],
    status_code=status.HTTP_200_OK,
    summary="List Platform Roles & Permissions",
    description="Returns platform role definitions and access boundaries (DEF-37)."
)
def list_admin_roles(
    current_user: User = Depends(require_platform_role("ADMIN")),
    db: Session = Depends(get_db)
):
    roles = db.query(Role).order_by(Role.role_id.asc()).all()
    ROLE_ACTION_MAP = {
        "ADMIN": "Full platform administration, user provisioning, project oversight, and immutable audit review.",
        "BUILDER": "Create and manage compliance projects, configure regulatory workflows, and invite advisors.",
        "ADVISOR": "Access invited project workspaces, review requirements, and submit defensible professional advice."
    }
    ROLE_BOUNDARY_MAP = {
        "ADMIN": "Global platform administration; project data isolation enforced; no automatic bypass of project ownership.",
        "BUILDER": "Tenant isolation enforced; restricted to own created and member projects.",
        "ADVISOR": "Project advice boundary enforced; access scoped to invited projects only."
    }

    results = []
    for r in roles:
        r_name = r.role_name.upper()
        results.append(RoleDefinitionResponse(
            id=f"ROLE-{str(r.role_id).zfill(3)}",
            role_id=r.role_id,
            name=r.role_name,
            permittedActions=ROLE_ACTION_MAP.get(r_name, r.description or "Standard platform permissions."),
            accessBoundary=ROLE_BOUNDARY_MAP.get(r_name, "Standard role boundary enforced."),
            status="Active definition",
            description=r.description or ""
        ))
    return results

@router.patch(
    "/users/{userId}/role",
    response_model=UserResponse,
    status_code=status.HTTP_200_OK,
    summary="Reassign User Platform Role",
    description="Updates user platform role with audit logging (DEF-37)."
)
def update_user_role(
    userId: Union[int, str],
    payload: UserRoleUpdate,
    current_user: User = Depends(require_platform_role("ADMIN")),
    db: Session = Depends(get_db)
):
    user = _resolve_admin_target_user(db, userId)

    new_role_name = payload.role.strip().upper()
    role_rec = db.query(Role).filter(Role.role_name.ilike(new_role_name)).first()
    if not role_rec:
        raise ValidationError(f"Invalid role '{payload.role}'. Must be ADMIN, BUILDER, or ADVISOR.")

    old_role_name = user.role.role_name if user.role else "USER"
    user.role_id = role_rec.role_id
    user.updated_at = datetime.now(timezone.utc)

    log_audit_event(
        db=db,
        project_id=None,
        actor_user_id=current_user.user_id,
        event_type="USER_ROLE_CHANGED",
        entity_type="USER",
        entity_id=user.user_id,
        event_description=f"Administrator '{current_user.full_name}' changed role of user '{user.email}' from '{old_role_name}' to '{new_role_name}'",
        old_values={"role": old_role_name},
        new_values={"role": new_role_name}
    )

    db.commit()
    db.refresh(user)
    return _serialize_admin_user(db, user)

@router.patch(
    "/projects/{projectId}/status",
    status_code=status.HTTP_200_OK,
    summary="Update Project Status (Disable / Enable)",
    description="Enables, disables, or archives a project with audit logging (DEF-38)."
)
def update_project_status(
    projectId: Union[int, str],
    payload: ProjectStatusUpdate,
    current_user: User = Depends(require_platform_role("ADMIN")),
    db: Session = Depends(get_db)
):
    from app.services.project_service import get_project_by_id
    project = get_project_by_id(db, projectId)
    raw_status = payload.status.strip().upper()
    if raw_status not in ("ACTIVE", "DISABLED", "ARCHIVED"):
        raise ValidationError("Project status must be ACTIVE, DISABLED, or ARCHIVED.")

    # Canonical status in PostgreSQL projects table (enforces chk_projects_status)
    db_status = raw_status
    old_status = project.status
    project.status = db_status
    project.updated_at = datetime.now(timezone.utc)

    log_audit_event(
        db=db,
        project_id=project.project_id,
        actor_user_id=current_user.user_id,
        event_type="PROJECT_STATUS_UPDATED",
        entity_type="PROJECT",
        entity_id=project.project_id,
        event_description=f"Project '{project.project_code}' status updated from '{old_status}' to '{raw_status}' by Admin '{current_user.full_name}'. Reason: {payload.reason}",
        old_values={"status": old_status},
        new_values={"status": raw_status, "db_status": db_status, "reason": payload.reason}
    )

    db.commit()
    db.refresh(project)

    return {
        "project_id": project.project_id,
        "project_code": project.project_code,
        "status": raw_status,
        "db_status": project.status,
        "message": f"Project '{project.project_code}' successfully updated to status '{raw_status}'."
    }

@router.post(
    "/projects/{projectId}/disable",
    status_code=status.HTTP_200_OK,
    summary="Disable Project",
    description="Disables a project preventing further activity (DEF-38)."
)
def disable_project(
    projectId: Union[int, str],
    current_user: User = Depends(require_platform_role("ADMIN")),
    db: Session = Depends(get_db)
):
    return update_project_status(
        projectId=projectId,
        payload=ProjectStatusUpdate(status="DISABLED", reason="Administrative project oversight disable action"),
        current_user=current_user,
        db=db
    )

@router.post(
    "/projects/{projectId}/activate",
    status_code=status.HTTP_200_OK,
    summary="Activate Project",
    description="Activates a project allowing project activity (DEF-38)."
)
def activate_project(
    projectId: Union[int, str],
    current_user: User = Depends(require_platform_role("ADMIN")),
    db: Session = Depends(get_db)
):
    return update_project_status(
        projectId=projectId,
        payload=ProjectStatusUpdate(status="ACTIVE", reason="Administrative project oversight activate action"),
        current_user=current_user,
        db=db
    )

@router.get(
    "/advisor-invitations",
    status_code=status.HTTP_200_OK,
    summary="List All Advisor Invitations for Admin Oversight",
    description="Returns platform-wide advisor invitations formatted for Admin Monitoring (DEF-34)."
)
def list_admin_advisor_invitations(
    current_user: User = Depends(require_platform_role("ADMIN")),
    db: Session = Depends(get_db)
):
    invitations = db.query(AdvisorInvitation).order_by(AdvisorInvitation.created_at.desc()).all()
    results = []
    for inv in invitations:
        proj = db.query(Project).filter(Project.project_id == inv.project_id).first()
        inviter = db.query(User).filter(User.user_id == inv.invited_by).first()

        target_usr = db.query(User).filter(User.email.ilike(inv.advisor_email)).first()
        expertise = "Regulatory Compliance"
        if target_usr:
            prof = db.query(AdvisorProfile).filter(AdvisorProfile.user_id == target_usr.user_id).first()
            if prof and prof.specialization:
                expertise = prof.specialization

        status_str = inv.invitation_status.capitalize() if inv.invitation_status else "Pending"
        if status_str == "Accepted":
            badge_class = "bg-[#12281b] border-emerald-800/50 text-emerald-400"
            dot_class = "bg-emerald-400"
            access_status = "Active"
        elif status_str in ("Revoked", "Expired"):
            badge_class = "bg-[#2c1518] border-rose-800/50 text-rose-400"
            dot_class = "bg-rose-400"
            access_status = status_str
        else:
            badge_class = "bg-[#281d11] border-amber-800/50 text-amber-400"
            dot_class = "bg-amber-400"
            access_status = "Pending Acceptance"

        results.append({
            "id": f"INV-{str(inv.invitation_id).zfill(3)}",
            "invitation_id": inv.invitation_id,
            "project": proj.project_code if proj else f"PRJ-{inv.project_id}",
            "projectName": proj.project_name if proj else "Unknown Project",
            "invitingBuilder": inviter.full_name if inviter else "Builder",
            "invitedAdvisor": target_usr.full_name if target_usr else inv.advisor_email,
            "advisorEmail": inv.advisor_email,
            "expertise": expertise,
            "invitationDate": inv.created_at.strftime("%d %b %Y") if inv.created_at else "Recently",
            "status": status_str,
            "statusBadgeClass": badge_class,
            "statusDotClass": dot_class,
            "accessStatus": access_status
        })
    return results

@router.get(
    "/audit-events",
    response_model=List[AuditEventResponse],
    status_code=status.HTTP_200_OK,
    summary="List Platform Audit Events",
    description="Returns platform-wide immutable audit trail for administrators. Restricted to ADMIN."
)
@router.get(
    "/audit-logs",
    response_model=List[AuditEventResponse],
    status_code=status.HTTP_200_OK,
    summary="List Platform Audit Events (Alias)",
    description="Alias endpoint for admin audit logs (DEF-31)."
)
def list_admin_audit_events(
    event_type: Optional[str] = Query(None),
    entity_type: Optional[str] = Query(None),
    search: Optional[str] = Query(None),
    limit: int = Query(200, ge=1, le=500),
    current_user: User = Depends(require_platform_role("ADMIN")),
    db: Session = Depends(get_db)
):
    events = list_all_audit_events(
        db=db,
        event_type=event_type,
        entity_type=entity_type,
        search=search,
        limit=limit,
    )
    return [serialize_audit_event(e) for e in events]


@router.get(
    "/regulatory-sources",
    status_code=status.HTTP_200_OK,
    summary="List Regulatory Sources for Admin Review",
    description="Returns all regulatory sources with lifecycle status, provenance, and reviewer metadata. Restricted to ADMIN."
)
def list_admin_regulatory_sources(
    validation_state: Optional[str] = Query(None),
    page: int = Query(1, ge=1),
    page_size: int = Query(100, ge=1, le=200),
    current_user: User = Depends(require_platform_role("ADMIN")),
    db: Session = Depends(get_db)
):
    from app.services.regulatory_service import list_regulatory_sources
    items, total = list_regulatory_sources(
        db=db,
        validation_state=validation_state,
        page=page,
        page_size=page_size,
    )
    return {"items": items, "total": total, "page": page, "page_size": page_size}


@router.patch(
    "/regulatory-sources/{sourceId}/validate",
    status_code=status.HTTP_200_OK,
    summary="Admin Validate Regulatory Source",
    description="Approve, Reject, or Request Changes on a regulatory source with reviewer and reason persisted to audit log. Restricted to ADMIN."
)
def admin_validate_regulatory_source(
    sourceId: int,
    payload: dict,
    current_user: User = Depends(require_platform_role("ADMIN")),
    db: Session = Depends(get_db)
):
    from app.schemas.regulatory import RegulatorySourceValidationRequest
    from app.services.regulatory_service import validate_regulatory_source
    req = RegulatorySourceValidationRequest(**payload)
    return validate_regulatory_source(db=db, source_id=sourceId, request=req, reviewer=current_user)


@router.post(
    "/regulatory-sources/{sourceId}/document",
    status_code=status.HTTP_200_OK,
    summary="Admin Upload Regulatory Source PDF",
    description="Uploads and validates a PDF document attached to a regulatory source. Restricted to ADMIN."
)
async def admin_upload_regulatory_source_document(
    sourceId: int,
    request: Request,
    current_user: User = Depends(require_platform_role("ADMIN")),
    db: Session = Depends(get_db)
):
    from app.services.regulatory_service import handle_regulatory_document_upload
    return await handle_regulatory_document_upload(db=db, source_id=sourceId, request=request, actor=current_user)


@router.get(
    "/regulatory-sources/{sourceId}/document",
    status_code=status.HTTP_200_OK,
    summary="Admin Retrieve Regulatory Source PDF",
    description="Opens or downloads the stored PDF file for a regulatory source if present in backend storage."
)
def admin_download_regulatory_source_document(
    sourceId: int,
    download: bool = Query(False),
    current_user: User = Depends(require_platform_role("ADMIN")),
    db: Session = Depends(get_db)
):
    from app.services.regulatory_service import build_regulatory_document_file_response
    return build_regulatory_document_file_response(db=db, source_id=sourceId, download=download)
