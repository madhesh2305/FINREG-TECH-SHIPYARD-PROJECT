"""Zero-schema per-project locking coordinator using PostgreSQL advisory locks or single-process locks for SQLite tests."""

from __future__ import annotations

from contextlib import contextmanager
import threading
from typing import Dict, Iterator
from sqlalchemy import text
from sqlalchemy.orm import Session

_LOCAL_PROJECT_LOCKS_GUARD = threading.Lock()
_LOCAL_PROJECT_LOCKS: Dict[int, threading.RLock] = {}


def _get_local_lock(project_id: int) -> threading.RLock:
    with _LOCAL_PROJECT_LOCKS_GUARD:
        lock = _LOCAL_PROJECT_LOCKS.get(project_id)
        if lock is None:
            lock = threading.RLock()
            _LOCAL_PROJECT_LOCKS[project_id] = lock
        return lock


@contextmanager
def project_coordination_lock(db: Session, project_id: int) -> Iterator[None]:
    """Acquire an exclusive project-scoped coordination lock without extra DB tables.

    - PostgreSQL: uses transaction-scoped pg_advisory_xact_lock(7100000 + pid) across all :8000 workers/instances.
    - SQLite (isolated single-process tests/dev): uses a process-local threading.RLock.
    """
    pid = int(project_id)
    bind = db.get_bind()
    dialect = getattr(getattr(bind, "dialect", None), "name", "")
    if dialect == "postgresql":
        # Namespace lock ID to avoid colliding with unrelated advisory locks
        lock_key = 71_000_000_000 + pid
        db.execute(text("SELECT pg_advisory_xact_lock(:k)"), {"k": lock_key})
        yield
        return

    local_lock = _get_local_lock(pid)
    with local_lock:
        yield
