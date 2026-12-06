"""Pydantic schemas for the Trusted Tools & Software directory and project tool tracking."""

from __future__ import annotations

import re
from datetime import datetime
from typing import List, Literal, Optional
from pydantic import BaseModel, Field, field_validator, model_validator

DIRECTORY_DISCLAIMER = (
    "Directory listing only. FinRegTech ShipYard does not integrate with, "
    "execute against, or transmit project data to this external vendor."
)

TOOL_ID_SLUG_REGEX = re.compile(r"^[a-z0-9][a-z0-9-]{1,63}$")

ToolUsageStatus = Literal["USED", "CONSIDERED"]


def validate_tool_slug(value: str) -> str:
    """Validate and normalize a curated tool slug identifier."""
    clean = (value or "").strip()
    if not clean or not TOOL_ID_SLUG_REGEX.fullmatch(clean):
        raise ValueError(
            "Invalid tool_id format. Expected a lowercase slug using letters, numbers, and hyphens (e.g. 'tool-complyadvantage')."
        )
    return clean


class DirectoryToolResponse(BaseModel):
    """Curated compliance tool entry from the platform directory."""

    id: str
    tool_id: str
    name: str
    provider: str
    category: str
    short_description: str
    full_description: str
    use_cases: List[str]
    jurisdictions: List[str]
    official_url: str
    source_reference: str
    last_checked_date: str
    review_status: str
    limitations_notes: str
    connection_type: str = "directory_only"
    version_license_notes: str = ""
    disclaimer: str = DIRECTORY_DISCLAIMER


class ProjectToolCreate(BaseModel):
    """Request payload for recording a curated tool against a project."""

    tool_id: str = Field(
        ...,
        min_length=2,
        max_length=64,
        description="Canonical directory tool slug (e.g. 'tool-complyadvantage').",
    )
    usage_status: ToolUsageStatus = Field(
        default="USED",
        description="Project usage classification: USED or CONSIDERED.",
    )
    notes: Optional[str] = Field(
        default=None,
        max_length=2000,
        description="Optional non-sensitive implementation or evaluation notes.",
    )

    @field_validator("tool_id")
    @classmethod
    def _validate_tool_id(cls, value: str) -> str:
        return validate_tool_slug(value)

    @field_validator("usage_status", mode="before")
    @classmethod
    def _normalize_usage_status(cls, value: object) -> object:
        if isinstance(value, str):
            return value.strip().upper()
        return value

    @field_validator("notes")
    @classmethod
    def _normalize_notes(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


class ProjectToolUpdate(BaseModel):
    """Request payload for updating notes or usage status of a project's recorded tool."""

    usage_status: Optional[ToolUsageStatus] = Field(
        default=None,
        description="Updated usage classification: USED or CONSIDERED.",
    )
    notes: Optional[str] = Field(
        default=None,
        max_length=2000,
        description="Updated implementation or evaluation notes (empty string or null clears notes).",
    )

    @field_validator("usage_status", mode="before")
    @classmethod
    def _normalize_usage_status(cls, value: object) -> object:
        if isinstance(value, str):
            return value.strip().upper()
        return value

    @field_validator("notes")
    @classmethod
    def _normalize_notes(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None

    @model_validator(mode="after")
    def _ensure_non_empty_patch(self) -> "ProjectToolUpdate":
        if not self.model_fields_set:
            raise ValueError("Provide at least one field ('notes' or 'usage_status') to update.")
        if "usage_status" in self.model_fields_set and self.usage_status is None:
            raise ValueError("usage_status cannot be null when provided.")
        return self


class ProjectToolResponse(DirectoryToolResponse):
    """Hydrated tool entry recorded against a specific project."""

    project_id: int
    project_code: str
    usage_status: ToolUsageStatus = "USED"
    notes: Optional[str] = None
    added_by_user_id: Optional[int] = None
    added_by: Optional[str] = None
    added_by_name: Optional[str] = None
    added_at: Optional[datetime] = None
    updated_by_user_id: Optional[int] = None
    updated_by: Optional[str] = None
    updated_at: Optional[datetime] = None


class ProjectToolDeleteResponse(BaseModel):
    """Confirmation payload after removing a tool association from a project."""

    success: bool = True
    project_id: int
    project_code: str
    tool_id: str
    tool_name: str
    message: str
