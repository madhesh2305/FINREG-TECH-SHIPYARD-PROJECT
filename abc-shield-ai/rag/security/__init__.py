"""Security module for ABC Shield RAG.

Provides deterministic runtime policy enforcement (RAG-11),
provider boundary validation (RAG-10), and resource controls (RAG-09).
"""

from rag.security.runtime_policy import (
    PolicyOutcome,
    PolicyDecision,
    RuntimeSecurityPolicy,
)
from rag.security.purge_fence import (
    PurgeFenceError,
    PurgeFenceRegistry,
    StalePurgeFenceError,
)
from rag.security.internal_auth import (
    InternalAuthContext,
    InternalAuthError,
    build_canonical_signing_string,
    compute_grant_sha256,
    verify_internal_signed_request,
)

__all__ = [
    "PolicyOutcome",
    "PolicyDecision",
    "RuntimeSecurityPolicy",
    "PurgeFenceError",
    "PurgeFenceRegistry",
    "StalePurgeFenceError",
    "InternalAuthContext",
    "InternalAuthError",
    "build_canonical_signing_string",
    "compute_grant_sha256",
    "verify_internal_signed_request",
]
