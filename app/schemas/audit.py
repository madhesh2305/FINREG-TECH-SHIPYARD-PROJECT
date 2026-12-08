from datetime import datetime
from typing import Any, Dict, Optional
from pydantic import BaseModel, ConfigDict, computed_field

class AuditEventResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    audit_event_id: int
    project_id: Optional[int] = None
    actor_user_id: Optional[int] = None
    actor_name: Optional[str] = None
    actor_email: Optional[str] = None
    actor_role: Optional[str] = None
    project_code: Optional[str] = None
    event_type: str
    entity_type: str
    entity_id: Optional[int] = None
    old_values: Dict[str, Any]
    new_values: Dict[str, Any]
    event_description: str
    created_at: datetime

    @computed_field
    @property
    def id(self) -> str:
        return f"AUD-{str(self.audit_event_id).zfill(4)}"

    @computed_field
    @property
    def dateTime(self) -> str:
        if self.created_at:
            return self.created_at.strftime("%d %b %Y, %H:%M UTC")
        return "Recently"

    @computed_field
    @property
    def timestamp(self) -> str:
        if self.created_at:
            return self.created_at.strftime("%d %b %Y, %H:%M UTC")
        return "Recently"

    @computed_field
    @property
    def user(self) -> str:
        return self.actor_name or self.actor_email or "System"

    @computed_field
    @property
    def role(self) -> str:
        return self.actor_role or "Platform"

    @computed_field
    @property
    def action(self) -> str:
        return self.event_type.replace("_", " ").title()

    @computed_field
    @property
    def eventType(self) -> str:
        return self.event_type

    @computed_field
    @property
    def relatedProject(self) -> str:
        if self.project_code:
            return self.project_code
        nv = self.new_values or {}
        ov = self.old_values or {}
        code_from_payload = nv.get("project_code") or ov.get("project_code")
        if code_from_payload:
            return str(code_from_payload)
        if self.project_id:
            return f"PRJ-{str(self.project_id).zfill(3)}"
        return "Platform System"

    @computed_field
    @property
    def affectedResource(self) -> str:
        nv = self.new_values or {}
        ov = self.old_values or {}
        if self.entity_type == "REGULATORY_SOURCE":
            code = nv.get("source_code") or ov.get("source_code") or f"SRC-{str(self.entity_id).zfill(3)}"
            title = nv.get("source_title") or ov.get("source_title")
            return f"{code}: {title}" if title else code
        if self.entity_type == "PROJECT":
            pcode = self.project_code or nv.get("project_code") or ov.get("project_code")
            pname = nv.get("project_name") or ov.get("project_name")
            if pcode and pname:
                return f"{pcode}: {pname}"
            if pcode:
                return pcode
        if self.entity_type == "PROJECT_TOOL":
            tname = nv.get("tool_name") or ov.get("tool_name")
            tid = nv.get("tool_id") or ov.get("tool_id")
            pcode = self.project_code or nv.get("project_code") or ov.get("project_code")
            label = tname or tid
            if pcode and label:
                return f"{pcode}: {label}"
            if label:
                return label
        if self.project_code:
            return f"{self.project_code} ({self.entity_type})"
        return f"{self.entity_type} #{self.entity_id}"

    @computed_field
    @property
    def result(self) -> str:
        return "Success"

    @computed_field
    @property
    def resultType(self) -> str:
        return "success"

    @computed_field
    @property
    def resultBadgeClass(self) -> str:
        return "border-emerald-800/80 bg-emerald-950/40 text-emerald-300"

    @computed_field
    @property
    def resultDotClass(self) -> str:
        return "bg-emerald-400"

    @computed_field
    @property
    def relevantDetails(self) -> str:
        return self.event_description

    @computed_field
    @property
    def eventCategory(self) -> str:
        et = (self.event_type or "").upper()
        ent = (self.entity_type or "").upper()
        if ent == "REGULATORY_SOURCE" or "SOURCE_" in et or "REQUIREMENT" in et:
            return "Regulatory Governance"
        if "ADVISOR" in et or "INVITATION" in et or ent == "ADVISOR_INVITATION":
            return "Advisor Engagement"
        if "USER" in et or "ROLE" in et:
            return "Identity & Access"
        if ent == "PROJECT_TOOL" or "PROJECT_TOOL_" in et:
            return "Project Tooling"
        if "PROJECT" in et or ent == "PROJECT" or self.project_id:
            return "Project Lifecycle" if "PROJECT_" in et else "Project Management"
        return "System Audit"
