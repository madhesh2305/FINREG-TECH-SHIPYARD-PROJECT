from typing import List, Optional
from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.orm import Session
from app.db.session import get_db
from app.models.identity import User
from app.models.project import Project, ProjectMember
from app.schemas.project import ProjectCreate, ProjectUpdate, ProjectResponse, DashboardSummary
from app.security.authentication import get_current_user
from app.security.authorization import ProjectAccessGuard, require_platform_role, require_project_member, require_project_owner
from app.services.project_service import (
    create_project,
    delete_project,
    list_user_projects,
    get_project_by_id,
    update_project,
    get_dashboard_summary,
    calculate_project_progress,
    get_project_workflow_status,
)

router = APIRouter(prefix="/projects", tags=["Project Management"])

def _get_project_advisors(db: Session, project_id: int) -> List[str]:
    from app.models.advisor import AdvisorInvitation
    advisors = []
    members = db.query(ProjectMember).join(User, User.user_id == ProjectMember.user_id).filter(
        ProjectMember.project_id == project_id,
        ProjectMember.member_status == "ACTIVE"
    ).all()
    for m in members:
        if m.user and m.service_role != "OWNER":
            advisors.append(m.user.full_name or m.user.email)
    invs = db.query(AdvisorInvitation).filter(
        AdvisorInvitation.project_id == project_id,
        AdvisorInvitation.invitation_status == "ACCEPTED"
    ).all()
    for inv in invs:
        u = db.query(User).filter(User.email.ilike(inv.advisor_email)).first()
        name = (u.full_name if (u and u.full_name) else inv.advisor_email)
        if name and name not in advisors:
            advisors.append(name)
    return advisors

def _resolve_caller_project_access(
    db: Session,
    project: Project,
    caller_user: Optional[User],
) -> tuple[Optional[str], Optional[str]]:
    if not caller_user:
        return None, None
    from app.models.advisor import AdvisorInvitation

    member = (
        db.query(ProjectMember)
        .filter(
            ProjectMember.project_id == project.project_id,
            ProjectMember.user_id == caller_user.user_id,
        )
        .order_by(ProjectMember.project_member_id.desc())
        .first()
    )
    if project.created_by == caller_user.user_id:
        mem_status = "ACTIVE"
    elif member is not None:
        mem_status = member.member_status
    else:
        mem_status = None

    inv_status = None
    if caller_user.email:
        inv = (
            db.query(AdvisorInvitation)
            .filter(
                AdvisorInvitation.project_id == project.project_id,
                AdvisorInvitation.advisor_email.ilike(caller_user.email.strip()),
            )
            .order_by(AdvisorInvitation.created_at.desc(), AdvisorInvitation.invitation_id.desc())
            .first()
        )
        if inv is not None:
            inv_status = inv.invitation_status
    return mem_status, inv_status


def _to_project_response(
    db: Session,
    project: Project,
    *,
    owner_name: Optional[str] = None,
    progress_override: Optional[int] = None,
    caller_user: Optional[User] = None,
) -> ProjectResponse:
    resolved_owner = owner_name or (project.creator.full_name if project.creator else None)
    caller_membership_status, caller_invitation_status = _resolve_caller_project_access(
        db=db, project=project, caller_user=caller_user
    )
    return ProjectResponse(
        project_id=project.project_id,
        project_name=project.project_name,
        project_code=project.project_code,
        status=project.status,
        created_by=project.created_by,
        owner_name=resolved_owner,
        organization="FinRegTech ShipYard",
        company="FinRegTech ShipYard",
        created_at=project.created_at,
        updated_at=project.updated_at,
        profile=project.profile,
        progress=progress_override if progress_override is not None else calculate_project_progress(db=db, project_id=project.project_id),
        assigned_advisors=_get_project_advisors(db=db, project_id=project.project_id),
        membership_status=caller_membership_status,
        invitation_status=caller_invitation_status,
    )


@router.get(
    "/summary",
    response_model=DashboardSummary,
    status_code=status.HTTP_200_OK,
    summary="Get Builder Dashboard Summary",
    description="Returns aggregate counts of active/archived projects, requirements, and members for the current user's authorized projects."
)
def get_summary(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    return get_dashboard_summary(db=db, user=current_user)

@router.get(
    "",
    response_model=List[ProjectResponse],
    status_code=status.HTTP_200_OK,
    summary="List Authorized Projects",
    description="Lists only projects where the authenticated user has an active project membership. Cross-project data is filtered at database query level."
)
def get_projects(
    status_filter: Optional[str] = Query(None, alias="status", pattern="^(ACTIVE|ARCHIVED|DISABLED)$"),
    search: Optional[str] = Query(None, description="Search term for name or project code"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    projects = list_user_projects(db=db, user=current_user, status=status_filter, search=search)
    return [_to_project_response(db, p, caller_user=current_user) for p in projects]

@router.post(
    "",
    response_model=ProjectResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Create Project",
    description="Transactionally creates a project, profile, assigns creator as OWNER (PROJECT_CONTROL), and generates an audit event."
)
def create_new_project(
    request: ProjectCreate,
    current_user: User = Depends(require_platform_role("BUILDER", "ADMIN")),
    db: Session = Depends(get_db)
):
    project = create_project(db=db, request=request, creator=current_user)
    return _to_project_response(db, project, owner_name=current_user.full_name, progress_override=0, caller_user=current_user)

from typing import List, Optional, Union

@router.get(
    "/{projectId}",
    response_model=ProjectResponse,
    status_code=status.HTTP_200_OK,
    summary="Get Project Details",
    description="Returns project details and regulatory profile. Enforces project-level authorization (returns 403 if caller is not an active member)."
)
def get_project(
    projectId: Union[int, str],
    membership: ProjectMember = Depends(require_project_member),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    project = get_project_by_id(db=db, project_id=membership.project_id)
    return _to_project_response(db, project, caller_user=current_user)

@router.patch(
    "/{projectId}",
    response_model=ProjectResponse,
    status_code=status.HTTP_200_OK,
    summary="Update Project",
    description="Updates project metadata, status, or regulatory profile. Restricted to project OWNER."
)
def patch_project(
    projectId: Union[int, str],
    request: ProjectUpdate,
    membership: ProjectMember = Depends(require_project_owner),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    project = update_project(db=db, project_id=membership.project_id, request=request, actor=current_user)
    return _to_project_response(db, project, caller_user=current_user)

@router.get(
    "/{projectId}/workflow",
    status_code=status.HTTP_200_OK,
    summary="Get Project Workflow Steps & State",
    description="Returns the 4 structured regulatory workflow steps with live status, completion, and metrics (DEF-30)."
)
def get_project_workflow(
    projectId: Union[int, str],
    membership: ProjectMember = Depends(require_project_member),
    db: Session = Depends(get_db)
):
    project = get_project_by_id(db=db, project_id=membership.project_id)
    return get_project_workflow_status(db=db, project=project)

@router.get(
    "/{projectId}/workflow/steps/{stepId}",
    status_code=status.HTTP_200_OK,
    summary="Get Project Workflow Step Details",
    description="Returns detailed workflow step status and items (DEF-30)."
)
def get_project_workflow_step(
    projectId: Union[int, str],
    stepId: Union[int, str],
    membership: ProjectMember = Depends(require_project_member),
    db: Session = Depends(get_db)
):
    project = get_project_by_id(db=db, project_id=membership.project_id)
    workflow_data = get_project_workflow_status(db=db, project=project)
    str_step = str(stepId).strip().lstrip("0")
    for step in workflow_data["steps"]:
        if str(step["step_id"]) == str_step or step["step_number"] == str(stepId).zfill(2) or step["name"].lower() == str(stepId).lower():
            return {
                "project_id": project.project_id,
                "project_code": project.project_code,
                "step": step
            }
    from app.core.exceptions import NotFoundError
    raise NotFoundError(f"Workflow step '{stepId}' not found in project '{project.project_code}'")


@router.delete(
    "/{projectId}",
    status_code=status.HTTP_200_OK,
    summary="Delete Project",
    description="Permanently removes a project and dependent records while preserving immutable audit history. Restricted to project OWNER."
)
def delete_project_endpoint(
    projectId: Union[int, str],
    membership: ProjectMember = Depends(require_project_owner),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    return delete_project(db=db, project_id=membership.project_id, actor=current_user)
