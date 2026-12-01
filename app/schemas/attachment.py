from datetime import datetime
from typing import Optional
from pydantic import BaseModel

class AttachmentResponse(BaseModel):
    attachment_id: int
    project_id: int
    uploaded_by: int
    original_filename: str
    file_size: int
    content_type: str
    category: str
    created_at: datetime
    activation_state: Optional[str] = None
    indexing_status: Optional[str] = None
    chunk_count: int = 0
    document_sha256: Optional[str] = None
    visibility: Optional[str] = None
