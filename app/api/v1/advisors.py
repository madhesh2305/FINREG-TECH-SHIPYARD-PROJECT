from typing import List, Optional, Union
from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.orm import Session
from app.db.session import get_db
from app.models.identity import User
from app.models.project import Project, ProjectMember
from app.models.advisor import AdvisorProfile, AdvisorInvitation
from app.schemas.advisor import (
    AdvisorProfileResponse,
    AdvisorInvitationCreate,
    AdvisorInvitationResponse,
    AdvisorSelectionRequest,
    AdvisorInboxInvitation
)
from app.security.authentication import get_current_user
from app.security.authorization import require_project_member, require_project_owner
from app.core.exceptions import NotFoundError
from app.services.advisor_service import (
    list_advisors,
    get_advisor_by_id,
    create_advisor_invitation,
    select_advisor_for_project,
    list_advisor_invitations,
    resend_advisor_invitation,
    revoke_advisor_invitation,
    cancel_advisor_invitation,
    accept_advisor_invitation,
    get_project_advisor_slot_summary,
    evaluate_advisor_project_eligibility,
)

router = APIRouter(tags=["Advisors & Invitations"])

def _to_advisor_response(a: AdvisorProfile, project_jurisdiction: Optional[str] = None) -> AdvisorProfileResponse:
    adv_jur, matches_jur, eligibility_note = evaluate_advisor_project_eligibility(a, project_jurisdiction)
    return AdvisorProfileResponse(
        advisor_profile_id=a.advisor_profile_id,
        user_id=a.user_id,
        full_name=a.user.full_name if a.user else "Unknown",
        email=a.user.email if a.user else "",
        organization_name=a.organization_name or "Independent Advisory",
        professional_title=a.professional_title or "Regulatory & Compliance Advisor",
        specialization=a.specialization or "Financial Crime Compliance & Regulatory Strategy",
        bio=a.bio or "",
        jurisdiction=adv_jur,
        matches_project_jurisdiction=matches_jur,
        eligibility_note=eligibility_note,
        created_at=a.created_at,
        updated_at=a.updated_at
    )


def _to_invitation_response(inv: AdvisorInvitation, db: Session) -> AdvisorInvitationResponse:
    proj = inv.project or db.query(Project).filter(Project.project_id == inv.project_id).first()
    return AdvisorInvitationResponse(
        invitation_id=inv.invitation_id,
        project_id=inv.project_id,
        project_code=proj.project_code if proj else f"PRJ-{inv.project_id}",
        project_name=proj.project_name if proj else f"Project {inv.project_id}",
        project_jurisdiction=proj.profile.jurisdiction if (proj and proj.profile) else None,
        builder_organization="FinRegTech ShipYard",
        invited_by=inv.invited_by,
        advisor_email=inv.advisor_email,
        access_level=inv.access_level,
        invitation_status=inv.invitation_status,
        invitation_token=inv.invitation_token,
        expires_at=inv.expires_at,
        accepted_at=inv.accepted_at,
        revoked_at=inv.revoked_at,
        created_at=inv.created_at,
    )

# -------------------------------------------------------------
# Global Advisor Directory
# -------------------------------------------------------------

@router.get(
    "/advisors",
    response_model=List[AdvisorProfileResponse],
    status_code=status.HTTP_200_OK,
    summary="List Verified Advisors",
    description="Returns public profiles of all registered and verified FCC advisors available across the platform."
)
def get_advisors(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    advisors = list_advisors(db=db)
    return [_to_advisor_response(a) for a in advisors]

@router.get(
    "/advisors/me/invitations",
    response_model=List[AdvisorInboxInvitation],
    status_code=status.HTTP_200_OK,
    summary="Get Current Advisor Inbox Invitations",
    description="Returns all active and pending invitations addressed to the authenticated advisor (alias for /users/me/invitations, DEF-34)."
)
def get_advisor_me_invitations(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    from app.api.v1.users import get_my_invitations
    return get_my_invitations(current_user=current_user, db=db)


@router.post(
    "/advisors/me/invitations/{invitationId}/accept",
    response_model=AdvisorInvitationResponse,
    status_code=status.HTTP_200_OK,
    summary="Accept Inbox Advisor Invitation",
    description="Resolves project from invitationId, marks invitation ACCEPTED, and activates ProjectMember in PostgreSQL."
)
def accept_my_inbox_invitation(
    invitationId: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    invitation = db.query(AdvisorInvitation).filter(AdvisorInvitation.invitation_id == invitationId).first()
    if not invitation:
        raise NotFoundError(f"Invitation with ID {invitationId} not found")
    inv = accept_advisor_invitation(
        db=db,
        project_id=invitation.project_id,
        invitation_id=invitationId,
        actor=current_user,
    )
    return _to_invitation_response(inv, db)

@router.get(
    "/advisors/{advisorId}",
    response_model=AdvisorProfileResponse,
    status_code=status.HTTP_200_OK,
    summary="Get Advisor Profile",
    description="Returns detailed profile of a specific advisor by advisor_profile_id."
)
def get_advisor(
    advisorId: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    advisor = get_advisor_by_id(db=db, advisor_id=advisorId)
    return _to_advisor_response(advisor)

from typing import List, Union

# -------------------------------------------------------------
# Project Advisor Invitations (Scoped under /projects/{projectId})
# -------------------------------------------------------------

@router.get(
    "/projects/{projectId}/advisor-invitations",
    response_model=List[AdvisorInvitationResponse],
    status_code=status.HTTP_200_OK,
    summary="List Project Advisor Invitations",
    description="Lists all advisor invitations issued for this project. Restricted to project OWNER (Builder)."
)
def get_project_invitations(
    projectId: Union[int, str],
    membership: ProjectMember = Depends(require_project_owner),
    db: Session = Depends(get_db)
):
    return [_to_invitation_response(inv, db) for inv in list_advisor_invitations(db=db, project_id=membership.project_id)]

@router.post(
    "/projects/{projectId}/advisor-invitations",
    response_model=AdvisorInvitationResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Invite Advisor to Project",
    description="Issues an advisor invitation token with expiration. Requires project OWNER role."
)
def invite_advisor(
    projectId: Union[int, str],
    request: AdvisorInvitationCreate,
    current_user: User = Depends(get_current_user),
    membership: ProjectMember = Depends(require_project_owner),
    db: Session = Depends(get_db)
):
    inv = create_advisor_invitation(db=db, project_id=membership.project_id, request=request, actor=current_user)
    return _to_invitation_response(inv, db)

@router.post(
    "/projects/{projectId}/advisors/select",
    response_model=AdvisorInvitationResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Select and Assign Advisor in Project Flow",
    description="Selects an eligible advisor from directory or email during initial project flow (DEF-33)."
)
def select_advisor(
    projectId: Union[int, str],
    request: AdvisorSelectionRequest,
    current_user: User = Depends(get_current_user),
    membership: ProjectMember = Depends(require_project_owner),
    db: Session = Depends(get_db)
):
    inv = select_advisor_for_project(db=db, project_id=membership.project_id, request=request, actor=current_user)
    return _to_invitation_response(inv, db)

@router.get(
    "/projects/{projectId}/advisors/eligible",
    response_model=List[AdvisorProfileResponse],
    status_code=status.HTTP_200_OK,
    summary="List Eligible Advisors for Project Selection",
    description="Returns verified advisors with jurisdictional alignment metadata for this project (DEF-33)."
)
def get_eligible_advisors(
    projectId: Union[int, str],
    strict_jurisdiction: bool = Query(False, description="When true, exclude advisors whose declared scope excludes the project's jurisdiction"),
    membership: ProjectMember = Depends(require_project_member),
    db: Session = Depends(get_db)
):
    project = db.query(Project).filter(Project.project_id == membership.project_id).first()
    proj_jur = project.profile.jurisdiction if (project and project.profile) else None
    advisors = list_advisors(db=db)
    responses = [_to_advisor_response(a, project_jurisdiction=proj_jur) for a in advisors]
    if strict_jurisdiction and proj_jur:
        responses = [r for r in responses if r.matches_project_jurisdiction is not False]
    return responses

@router.post(
    "/projects/{projectId}/advisor-invitations/{invitationId}/resend",
    response_model=AdvisorInvitationResponse,
    status_code=status.HTTP_200_OK,
    summary="Resend Advisor Invitation",
    description="Regenerates invitation token and extends expiration. Requires project OWNER role. Validates project boundaries."
)
def resend_invitation(
    projectId: Union[int, str],
    invitationId: int,
    current_user: User = Depends(get_current_user),
    membership: ProjectMember = Depends(require_project_owner),
    db: Session = Depends(get_db)
):
    inv = resend_advisor_invitation(db=db, project_id=membership.project_id, invitation_id=invitationId, actor=current_user)
    return _to_invitation_response(inv, db)

@router.post(
    "/projects/{projectId}/advisor-invitations/{invitationId}/revoke",
    response_model=AdvisorInvitationResponse,
    status_code=status.HTTP_200_OK,
    summary="Revoke Advisor Invitation",
    description="Marks a pending invitation as REVOKED. Requires project OWNER role. Validates project boundaries."
)
def revoke_invitation(
    projectId: Union[int, str],
    invitationId: int,
    current_user: User = Depends(get_current_user),
    membership: ProjectMember = Depends(require_project_owner),
    db: Session = Depends(get_db)
):
    inv = revoke_advisor_invitation(db=db, project_id=membership.project_id, invitation_id=invitationId, actor=current_user)
    return _to_invitation_response(inv, db)

@router.get(
    "/projects/{projectId}/advisor-summary",
    status_code=status.HTTP_200_OK,
    summary="Get Project Advisor Counts & 2-Advisor Limit Summary",
    description="Returns separated directory count, pending invitations, accepted advisors, and occupied slots under the 2-advisor policy."
)
def get_project_advisor_summary(
    projectId: Union[int, str],
    membership: ProjectMember = Depends(require_project_member),
    db: Session = Depends(get_db)
):
    slot_summary = get_project_advisor_slot_summary(db=db, project_id=membership.project_id)
    directory_count = db.query(AdvisorProfile).count()
    return {
        "project_id": membership.project_id,
        "directory_advisors_count": directory_count,
        "active_advisors_count": slot_summary["active_advisors"],
        "pending_invitations_count": slot_summary["pending_invitations"],
        "occupied_advisor_slots": slot_summary["occupied_slots"],
        "remaining_advisor_slots": slot_summary["remaining_slots"],
        "max_advisors": slot_summary["max_advisors"],
        "counts_rule": slot_summary["counts_rule"],
    }


@router.post(
    "/projects/{projectId}/advisor-invitations/{invitationId}/accept",
    response_model=AdvisorInvitationResponse,
    status_code=status.HTTP_200_OK,
    summary="Accept Advisor Invitation",
    description="Marks invitation as ACCEPTED and creates active project membership."
)
def accept_invitation(
    projectId: Union[int, str],
    invitationId: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    from app.services.project_service import get_project_by_id
    p_id = get_project_by_id(db=db, project_id=projectId).project_id
    inv = accept_advisor_invitation(db=db, project_id=p_id, invitation_id=invitationId, actor=current_user)
    return _to_invitation_response(inv, db)

@router.post(
    "/projects/{projectId}/advisor-invitations/{invitationId}/cancel",
    response_model=AdvisorInvitationResponse,
    status_code=status.HTTP_200_OK,
    summary="Cancel Advisor Invitation",
    description="Marks an advisor invitation as REVOKED and revokes project access (UAT-INV-02, UAT-AUD-01). Requires project OWNER."
)
def cancel_invitation_post(
    projectId: Union[int, str],
    invitationId: int,
    current_user: User = Depends(get_current_user),
    membership: ProjectMember = Depends(require_project_owner),
    db: Session = Depends(get_db)
):
    inv = cancel_advisor_invitation(db=db, project_id=membership.project_id, invitation_id=invitationId, actor=current_user)
    return _to_invitation_response(inv, db)

@router.delete(
    "/projects/{projectId}/advisor-invitations/{invitationId}",
    response_model=AdvisorInvitationResponse,
    status_code=status.HTTP_200_OK,
    summary="Cancel/Delete Advisor Invitation (REST)",
    description="Marks an advisor invitation as REVOKED via DELETE and revokes project access (UAT-INV-02, UAT-AUD-01). Requires project OWNER."
)
def cancel_invitation_delete(
    projectId: Union[int, str],
    invitationId: int,
    current_user: User = Depends(get_current_user),
    membership: ProjectMember = Depends(require_project_owner),
    db: Session = Depends(get_db)
):
    inv = cancel_advisor_invitation(db=db, project_id=membership.project_id, invitation_id=invitationId, actor=current_user)
    return _to_invitation_response(inv, db)

