"""REST API routes for the Trusted Tools & Software directory and project associations."""

from typing import List, Optional
from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.models.identity import User
from app.models.project import ProjectMember
from app.schemas.tool import (
    DirectoryToolResponse,
    ProjectToolCreate,
    ProjectToolDeleteResponse,
    ProjectToolResponse,
    ProjectToolUpdate,
)
from app.security.authentication import get_current_user
from app.security.authorization import require_project_member, require_project_owner
from app.services.tool_service import (
    add_project_tool,
    get_directory_tool,
    list_directory_tools,
    list_project_tools,
    remove_project_tool,
    update_project_tool,
)

router = APIRouter(tags=["Trusted Tools & Software"])


@router.get(
    "/tools",
    response_model=List[DirectoryToolResponse],
    status_code=status.HTTP_200_OK,
    summary="List Curated Directory Tools",
    description="Returns curated directory-only compliance software entries with optional filtering.",
)
def get_tools(
    search: Optional[str] = Query(None, description="Search by tool name, provider, description, or use case"),
    category: Optional[str] = Query(None, description="Filter by compliance tool category"),
    jurisdiction: Optional[str] = Query(None, description="Filter by supported jurisdiction"),
    review_status: Optional[str] = Query(None, description="Filter by directory review status"),
    current_user: User = Depends(get_current_user),
):
    return list_directory_tools(
        search=search,
        category=category,
        jurisdiction=jurisdiction,
        review_status=review_status,
    )


@router.get(
    "/tools/{toolId}",
    response_model=DirectoryToolResponse,
    status_code=status.HTTP_200_OK,
    summary="Get Directory Tool Details",
    description="Returns metadata, limitations, and directory-only governance disclaimer for a single curated tool.",
)
def get_tool_details(
    toolId: str,
    current_user: User = Depends(get_current_user),
):
    return get_directory_tool(toolId)


@router.get(
    "/projects/{projectId}/tools",
    response_model=List[ProjectToolResponse],
    status_code=status.HTTP_200_OK,
    summary="List Project Tools",
    description="Returns directory tools recorded against the specified project for active project members.",
)
def get_project_tools_route(
    membership: ProjectMember = Depends(require_project_member),
    db: Session = Depends(get_db),
):
    return list_project_tools(db=db, project_id=membership.project_id)


@router.post(
    "/projects/{projectId}/tools",
    response_model=ProjectToolResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Add Tool to Project",
    description="Records an approved curated directory tool as USED or CONSIDERED on the project (owner only).",
)
def add_project_tool_route(
    payload: ProjectToolCreate,
    membership: ProjectMember = Depends(require_project_owner),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return add_project_tool(
        db=db,
        project_id=membership.project_id,
        payload=payload,
        actor=current_user,
    )


@router.patch(
    "/projects/{projectId}/tools/{toolId}",
    response_model=ProjectToolResponse,
    status_code=status.HTTP_200_OK,
    summary="Update Project Tool Notes or Status",
    description="Updates usage_status or implementation notes on an existing project tool record (owner only).",
)
def update_project_tool_route(
    toolId: str,
    payload: ProjectToolUpdate,
    membership: ProjectMember = Depends(require_project_owner),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return update_project_tool(
        db=db,
        project_id=membership.project_id,
        tool_id=toolId,
        payload=payload,
        actor=current_user,
    )


@router.delete(
    "/projects/{projectId}/tools/{toolId}",
    response_model=ProjectToolDeleteResponse,
    status_code=status.HTTP_200_OK,
    summary="Remove Tool from Project",
    description="Removes a recorded tool association from the project and records an audit event (owner only).",
)
def remove_project_tool_route(
    toolId: str,
    membership: ProjectMember = Depends(require_project_owner),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return remove_project_tool(
        db=db,
        project_id=membership.project_id,
        tool_id=toolId,
        actor=current_user,
    )
