from typing import Any, Dict, List, Optional, Union
from pydantic import BaseModel, Field, field_validator

_FORBIDDEN_CONTEXT_KEYS = frozenset({
    "is_approved_for_rag",
    "bypass_review",
    "bypass_auth",
    "force_winner",
    "authorized_doc_ids",
    "execution_scope",
    "project_id",
    "document_owner_id",
    "activation_state",
    "visibility",
    "decision",
    "human_review_required",
})


def _sanitize_context(val: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if val is None:
        return None
    if len(val) > 20:
        raise ValueError("context dictionary exceeds maximum key count of 20.")
    clean: Dict[str, Any] = {}
    for k, v in val.items():
        kl = str(k).strip().lower()
        if kl in _FORBIDDEN_CONTEXT_KEYS or kl.startswith(("_internal_", "x_internal_")):
            continue
        clean[k] = v[:500] if isinstance(v, str) and len(v) > 500 else v
    return clean


def _validate_bounded_ids(val: Optional[List[Any]]) -> Optional[List[Any]]:
    if val is None:
        return None
    if len(val) > 50:
        raise ValueError("Identifier list exceeds maximum size of 50 items.")
    for item in val:
        if len(str(item).strip()) > 64:
            raise ValueError("Identifier exceeds maximum length of 64 characters.")
    return val


class RetrievalRequest(BaseModel):
    query: str = Field(..., min_length=3, max_length=2000, description="Regulatory requirement or compliance query")
    top_k: int = Field(5, ge=1, le=20, description="Maximum number of grounded sources to retrieve")

class CitationItem(BaseModel):
    source_id: int
    source_title: str
    issuing_authority: str
    jurisdiction: str
    source_url: str
    topic: str
    applicability_rationale: str
    relevance_summary: str

class RetrievalResponse(BaseModel):
    query: str
    status: str = Field(..., description="Status: 'GROUNDED_EVIDENCE_FOUND' or 'NO_SOURCE_FOUND'")
    citations: List[CitationItem] = []
    disclaimer: str = "AI retrieval provides source citations for human review. It does not provide legal advice or regulatory certification."

class RAGAnalyzeRequest(BaseModel):
    query: str = Field(..., max_length=2000, description="Natural language regulatory or compliance question")
    projectId: Optional[Union[int, str]] = Field(None, description="Project ID or project code for authorization context")
    project_id: Optional[Union[int, str]] = Field(None, description="Snake_case alias for projectId")
    role: Optional[str] = Field(None, max_length=64, description="Optional user role hint")
    requirement_ids: Optional[List[str]] = Field(None, description="Optional project requirement IDs to scope analysis")
    advisor_advice_ids: Optional[List[Union[int, str]]] = Field(None, description="Optional advice record IDs to compare")
    context: Optional[Dict[str, Any]] = Field(None, description="Optional context hints (e.g. jurisdiction, filter_approved_only)")

    @field_validator("requirement_ids", "advisor_advice_ids")
    @classmethod
    def check_id_lists(cls, v):
        return _validate_bounded_ids(v)

    @field_validator("context")
    @classmethod
    def check_context(cls, v):
        return _sanitize_context(v)

    @property
    def resolved_project_id(self) -> Optional[Union[int, str]]:
        return self.projectId if self.projectId is not None else self.project_id




class AdviceItemPayload(BaseModel):
    advice_id: str = Field(..., max_length=64, description="Advice identifier (e.g. ADV-001)")
    advice_text: str = Field(..., min_length=1, max_length=4000, description="Natural language advice content")
    advisor_name: Optional[str] = Field(None, max_length=150, description="Advisor name or title")
    source_reference: Optional[str] = Field(None, max_length=250, description="Claimed source reference")

class RAGCompareRequest(BaseModel):
    comparison_id: Optional[str] = Field(None, max_length=64, description="Correlation comparison identifier")
    projectId: Optional[Union[int, str]] = Field(None, description="Project ID for authorization")
    project_id: Optional[Union[int, str]] = Field(None, description="Snake_case alias for projectId")
    advisor_1: AdviceItemPayload = Field(..., description="First advisor position")
    advisor_2: AdviceItemPayload = Field(..., description="Second advisor position")
    context: Optional[Dict[str, Any]] = Field(None, description="Optional context parameters (e.g. jurisdiction)")

    @field_validator("context")
    @classmethod
    def check_context(cls, v):
        return _sanitize_context(v)

    @property
    def resolved_project_id(self) -> Optional[Union[int, str]]:
        return self.projectId if self.projectId is not None else self.project_id


class RAGHealthResponse(BaseModel):
    status: str = Field("ok", description="RAG service health status")
    service: str = Field("finreg-rag-engine", description="Service identifier")
    details: Optional[Dict[str, Any]] = None


class QueryRequestPayload(BaseModel):
    query: str = Field(..., max_length=2000, description="Natural language regulatory or compliance question")
    project_id: Optional[Union[int, str]] = Field(None, description="Project ID or project code, or null for public corpus")
    projectId: Optional[Union[int, str]] = Field(None, description="CamelCase alias for project_id")
    requirement_ids: Optional[List[str]] = Field(None, description="Optional requirement identifiers")
    advisor_advice_ids: Optional[List[Union[int, str]]] = Field(None, description="Optional advice identifiers")
    context: Optional[Dict[str, Any]] = Field(None, description="Optional context dictionary")
    filter_approved_only: Optional[bool] = Field(False, description="Filter only approved sources")

    @field_validator("requirement_ids", "advisor_advice_ids")
    @classmethod
    def check_id_lists(cls, v):
        return _validate_bounded_ids(v)

    @field_validator("context")
    @classmethod
    def check_context(cls, v):
        return _sanitize_context(v)

    @property
    def resolved_project_id(self) -> Optional[Union[int, str]]:
        val = self.project_id if self.project_id is not None else self.projectId
        if val in (None, "null", "None", ""):
            return None
        return val


class CompareRequestPayload(BaseModel):
    project_id: Optional[Union[int, str]] = Field(None, description="Project ID or project code")
    projectId: Optional[Union[int, str]] = Field(None, description="CamelCase alias for project_id")
    comparison_id: Optional[str] = Field(None, max_length=64, description="Correlation comparison identifier")
    advisor_1_id: Optional[str] = Field(None, max_length=64, description="Identifier of Advisor 1 (e.g. ADV-101)")
    advisor_2_id: Optional[str] = Field(None, max_length=64, description="Identifier of Advisor 2 (e.g. ADV-102)")
    topic: Optional[str] = Field(None, max_length=250, description="Comparison topic")
    advisor_1: Optional[AdviceItemPayload] = Field(None, description="First advisor position if provided")
    advisor_2: Optional[AdviceItemPayload] = Field(None, description="Second advisor position if provided")
    context: Optional[Dict[str, Any]] = Field(None, description="Optional context hints")

    @field_validator("context")
    @classmethod
    def check_context(cls, v):
        return _sanitize_context(v)

    @property
    def resolved_project_id(self) -> Optional[Union[int, str]]:
        val = self.project_id if self.project_id is not None else self.projectId
        if val in (None, "null", "None", ""):
            return None
        return val




