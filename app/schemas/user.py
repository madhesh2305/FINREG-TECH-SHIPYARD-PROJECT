from datetime import datetime
from typing import List, Optional
from pydantic import BaseModel, ConfigDict, EmailStr

class UserUpdateRequest(BaseModel):
    full_name: Optional[str] = None

class UserMembershipContext(BaseModel):
    project_id: int
    project_name: str
    project_code: str
    service_role: str
    service_scope: str
    member_status: str

class UserResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    user_id: int
    full_name: str
    email: EmailStr
    is_active: bool
    platform_role: str
    organization: Optional[str] = None
    last_login_at: Optional[datetime] = None
    created_at: datetime
    updated_at: datetime


class AdminUserDetailResponse(UserResponse):
    memberships: List[UserMembershipContext] = []

class CurrentUserContext(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    user_id: int
    full_name: str
    email: EmailStr
    is_active: bool
    platform_role: str
    memberships: List[UserMembershipContext] = []
