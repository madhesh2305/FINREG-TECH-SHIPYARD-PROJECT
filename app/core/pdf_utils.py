"""Shared PDF upload extraction, structural validation, and safe temp/storage helpers."""

import base64
import hashlib
import io
import json
import os
import tempfile
from typing import Optional, Tuple, Union

import pypdf
from fastapi import Request

from app.core.exceptions import ValidationError

MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024  # 10 MB


def validate_pdf_structure(file_path_or_bytes: Union[str, bytes]) -> int:
    """
    Validate structural integrity of a PDF document using pypdf parser and return page count.
    Ensures the payload conforms to PDF structure and rejects empty, truncated, or spoofed inputs.
    """
    close_needed = False
    if isinstance(file_path_or_bytes, bytes):
        if not file_path_or_bytes:
            raise ValidationError("Uploaded file is empty")
        if len(file_path_or_bytes) < 32:
            raise ValidationError("Invalid PDF format. File is too small to be a valid PDF document")
        stream = io.BytesIO(file_path_or_bytes)
    else:
        if not os.path.exists(file_path_or_bytes) or os.path.getsize(file_path_or_bytes) == 0:
            raise ValidationError("Uploaded file is empty")
        if os.path.getsize(file_path_or_bytes) < 32:
            raise ValidationError("Invalid PDF format. File is too small to be a valid PDF document")
        stream = open(file_path_or_bytes, "rb")
        close_needed = True

    try:
        reader = pypdf.PdfReader(stream, strict=False)
        page_count = len(reader.pages)
        if page_count < 1:
            raise ValidationError("Invalid PDF format. Document contains no readable pages")
        return page_count
    except ValidationError:
        raise
    except Exception as exc:
        raise ValidationError(f"Invalid PDF format. Document structure failed validation: {type(exc).__name__}")
    finally:
        if close_needed:
            try:
                stream.close()
            except Exception:
                pass


def compute_file_sha256(file_path: str) -> str:
    """Compute SHA-256 hex digest of a file on disk using bounded reads."""
    hasher = hashlib.sha256()
    with open(file_path, "rb") as fh:
        while True:
            chunk = fh.read(65536)
            if not chunk:
                break
            hasher.update(chunk)
    return hasher.hexdigest()


async def save_validated_pdf_to_temp(
    request: Request,
    temp_dir: str,
    default_category: str = "ADVISORY_REFERENCE",
) -> Tuple[str, str, int, str, int]:
    """
    Stream multipart or base64-JSON PDF upload into a temporary file, enforce size/extension/pypdf checks,
    and return (tmp_path, clean_filename, file_size_bytes, category, page_count).
    Caller owns cleaning up or moving tmp_path on error/success.
    """
    raw_content_type = request.headers.get("content-type", "")
    content_len_header = request.headers.get("content-length")
    if content_len_header:
        try:
            cl = int(content_len_header)
            if cl > MAX_FILE_SIZE_BYTES + 65536:
                raise ValidationError(f"Request payload exceeds maximum allowable limit of 10MB (got {cl} bytes)")
        except ValueError:
            pass

    os.makedirs(temp_dir, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=temp_dir, prefix="up_", suffix=".tmp", delete=False) as tmp_file:
        tmp_path = tmp_file.name

    filename: Optional[str] = None
    category = default_category
    file_bytes_written = 0

    try:
        if "multipart/form-data" in raw_content_type.lower():
            form = await request.form()
            file_item = form.get("file")
            category_item = form.get("category")
            if category_item and isinstance(category_item, str):
                category = category_item.strip()

            if not file_item:
                raise ValidationError("No file uploaded. Expected 'file' field in multipart form data")

            filename = file_item.filename if hasattr(file_item, "filename") else "document.pdf"
            with open(tmp_path, "wb") as f:
                while True:
                    chunk = await file_item.read(65536)
                    if not chunk:
                        break
                    file_bytes_written += len(chunk)
                    if file_bytes_written > MAX_FILE_SIZE_BYTES:
                        raise ValidationError("File size exceeds maximum allowable limit of 10MB")
                    f.write(chunk)
        elif "application/json" in raw_content_type.lower():
            body = await request.body()
            if len(body) > MAX_FILE_SIZE_BYTES + 65536:
                raise ValidationError("Payload size exceeds maximum allowable limit of 10MB")
            try:
                body_json = json.loads(body.decode("utf-8"))
            except Exception:
                raise ValidationError("Invalid JSON payload")
            filename = body_json.get("filename", "document.pdf")
            category = body_json.get("category", default_category)
            b64_content = body_json.get("content_base64", "")
            try:
                decoded = base64.b64decode(b64_content)
            except Exception:
                raise ValidationError("Invalid base64 payload")
            file_bytes_written = len(decoded)
            if file_bytes_written > MAX_FILE_SIZE_BYTES:
                raise ValidationError("File size exceeds maximum allowable limit of 10MB")
            with open(tmp_path, "wb") as f:
                f.write(decoded)
        else:
            raise ValidationError(f"Unsupported content type: {raw_content_type}. Expected multipart/form-data or application/json")

        clean_filename = os.path.basename(filename or "document.pdf").strip()
        if not clean_filename or "\x00" in clean_filename:
            raise ValidationError("Invalid filename")
        if not clean_filename.lower().endswith(".pdf"):
            raise ValidationError("Only PDF files are supported. File extension must be .pdf")
        if file_bytes_written == 0:
            raise ValidationError("Uploaded file is empty")

        page_count = validate_pdf_structure(tmp_path)
        return tmp_path, clean_filename, file_bytes_written, category, page_count
    except Exception:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass
        raise
