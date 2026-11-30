import time
import threading
from collections import defaultdict
from typing import Callable, Dict, List, Optional, Union
from fastapi import Request, status
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.core.config import settings

# Thread-safe sliding window storage for IP-based rate limiting
_rate_limit_lock = threading.Lock()
_request_records: Dict[str, List[float]] = defaultdict(list)
_last_global_cleanup: float = 0.0


def get_client_ip(request: Request) -> str:
    """Extract client IP address safely without trusting spoofable proxy headers from untrusted peers."""
    direct_ip = request.client.host if (request.client and request.client.host) else "127.0.0.1"
    trusted_proxies = set(getattr(settings, "RATE_LIMIT_TRUSTED_PROXIES", ["127.0.0.1", "::1", "testclient"]))
    env = str(getattr(settings, "ENVIRONMENT", "development")).strip().lower()
    trust_proxy = bool(getattr(settings, "RATE_LIMIT_TRUST_PROXY_HEADERS", False))
    allow_testclient_xff = env != "production" and direct_ip == "testclient"

    if (trust_proxy or allow_testclient_xff) and direct_ip in trusted_proxies:
        forwarded = request.headers.get("X-Forwarded-For")
        if forwarded:
            # Traverse right-to-left to pick the closest IP not belonging to a trusted proxy
            hops = [h.strip() for h in forwarded.split(",") if h.strip()]
            for hop in reversed(hops):
                if hop not in trusted_proxies:
                    return hop
            if hops:
                return hops[0]
    return direct_ip


def reset_rate_limits() -> None:
    """Utility to clear rate limit buckets (primarily for testing)."""
    with _rate_limit_lock:
        _request_records.clear()


class RateLimiter:
    """Thread-safe sliding-window in-memory rate limiter dependency for FastAPI."""

    def __init__(
        self,
        key: str,
        max_requests: Union[int, Callable[[], int]],
        window_seconds: Union[int, Callable[[], int]] = 60
    ):
        self.key = key
        self._max_requests = max_requests
        self._window_seconds = window_seconds

    @property
    def max_requests(self) -> int:
        if callable(self._max_requests):
            return self._max_requests()
        return self._max_requests

    @property
    def window_seconds(self) -> int:
        if callable(self._window_seconds):
            return self._window_seconds()
        return self._window_seconds

    async def __call__(self, request: Request) -> None:
        if not settings.RATE_LIMIT_ENABLED:
            return

        client_ip = get_client_ip(request)
        bucket_key = f"{self.key}:{client_ip}"
        now = time.monotonic()
        effective_max = self.max_requests
        effective_window = self.window_seconds

        with _rate_limit_lock:
            global _last_global_cleanup
            # Periodic cleanup every 300 seconds to prevent memory unbounded growth
            if now - _last_global_cleanup > 300.0:
                stale_keys = []
                for k, ts_list in _request_records.items():
                    cutoff = now - 300.0
                    _request_records[k] = [t for t in ts_list if t > cutoff]
                    if not _request_records[k]:
                        stale_keys.append(k)
                for k in stale_keys:
                    _request_records.pop(k, None)
                _last_global_cleanup = now

            timestamps = _request_records[bucket_key]
            cutoff = now - effective_window
            # Retain only timestamps inside the sliding window
            valid_timestamps = [t for t in timestamps if t > cutoff]
            _request_records[bucket_key] = valid_timestamps

            if len(valid_timestamps) >= effective_max:
                oldest = valid_timestamps[0]
                retry_after = max(1, int(effective_window - (now - oldest)))
                headers = {
                    "Retry-After": str(retry_after),
                    "X-RateLimit-Limit": str(effective_max),
                    "X-RateLimit-Remaining": "0",
                    "X-RateLimit-Reset": str(retry_after),
                }
                raise StarletteHTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail="Too many requests. Please wait before retrying.",
                    headers=headers,
                )

            # Record this valid request
            _request_records[bucket_key].append(now)


ai_query_limiter = RateLimiter(
    key="ai_query",
    max_requests=lambda: settings.RATE_LIMIT_AI_QUERY_MAX,
    window_seconds=lambda: settings.RATE_LIMIT_AI_QUERY_WINDOW_SECONDS,
)
