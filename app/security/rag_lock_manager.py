"""Per-project concurrency coordination locks for multi-worker PostgreSQL and single-process SQLite tests.

PostgreSQL uses either:
- Transaction-scoped `pg_advisory_xact_lock` (`session_scoped=False`) for single-commit critical sections, OR
- Session-scoped `pg_advisory_lock` / `pg_advisory_unlock` pinned to a dedicated AUTOCOMMIT connection
  (`session_scoped=True`) for multi-commit lifecycle workflows (upload -> stage -> activate, revoke -> delete,
  reconciliation). The pinned connection is strictly invalidated/destroyed if unlock ever fails so a locked
  connection is NEVER returned to the SQLAlchemy pool.

Non-PostgreSQL backends (such as isolated SQLite test harnesses) use process-local `threading.RLock` only
and do NOT synchronize across separate OS worker processes.
"""

from __future__ import annotations

from contextlib import contextmanager
import logging
import threading
from typing import Dict, Iterator, Tuple
from sqlalchemy import text
from sqlalchemy.orm import Session

logger = logging.getLogger(__name__)

_LOCAL_PROJECT_LOCKS_GUARD = threading.Lock()
_LOCAL_PROJECT_LOCKS: Dict[int, threading.RLock] = {}
_THREAD_LOCK_STATE = threading.local()

_PG_ADVISORY_PROJECT_LOCK_BASE = 71_000_000_000


def _get_local_lock(project_id: int) -> threading.RLock:
    with _LOCAL_PROJECT_LOCKS_GUARD:
        lock = _LOCAL_PROJECT_LOCKS.get(project_id)
        if lock is None:
            lock = threading.RLock()
            _LOCAL_PROJECT_LOCKS[project_id] = lock
        return lock


def _get_thread_depth_map() -> Dict[Tuple[int, int], int]:
    depths = getattr(_THREAD_LOCK_STATE, "pg_depths", None)
    if depths is None:
        depths = {}
        _THREAD_LOCK_STATE.pg_depths = depths
    return depths


@contextmanager
def project_coordination_lock(
    db: Session,
    project_id: int,
    *,
    session_scoped: bool = False,
) -> Iterator[None]:
    """Acquire an exclusive per-project coordination lock across upload/reindex/delete/reconcile/dedup.

    Args:
        db: Active SQLAlchemy session bound to PostgreSQL or SQLite.
        project_id: Numeric project identifier determining canonical lock order (`71_000_000_000 + pid`).
        session_scoped: When True on PostgreSQL, pins an isolated AUTOCOMMIT connection and holds
            `pg_advisory_lock` across intermediate `db.commit()` calls until exiting the outermost
            `with` block (releasing via `pg_advisory_unlock` in a guaranteed `finally`).
            When False on PostgreSQL, holds `pg_advisory_xact_lock` for a single transaction.
    """
    pid = int(project_id)
    local_lock = _get_local_lock(pid)

    with local_lock:
        bind = db.get_bind()
        dialect = getattr(getattr(bind, "dialect", None), "name", "")
        if dialect != "postgresql":
            yield
            return

        lock_key = _PG_ADVISORY_PROJECT_LOCK_BASE + pid
        depth_key = (id(bind), lock_key)
        depths = _get_thread_depth_map()
        current_depth = depths.get(depth_key, 0)

        # Safe re-entrancy on the same thread/engine when already holding a session-scoped PG lock:
        # avoids self-deadlocking by opening a second connection for the same advisory lock key.
        if current_depth > 0:
            depths[depth_key] = current_depth + 1
            try:
                yield
            finally:
                remaining = depths.get(depth_key, 1) - 1
                if remaining <= 0:
                    depths.pop(depth_key, None)
                else:
                    depths[depth_key] = remaining
            return

        if not session_scoped:
            db.execute(text("SELECT pg_advisory_xact_lock(:k)"), {"k": lock_key})
            yield
            return

        lock_conn = None
        unlocked_cleanly = False
        try:
            lock_conn = bind.connect().execution_options(isolation_level="AUTOCOMMIT")
            lock_conn.execute(text("SELECT pg_advisory_lock(:k)"), {"k": lock_key})
            depths[depth_key] = 1
            yield
        finally:
            depths.pop(depth_key, None)
            if lock_conn is not None:
                try:
                    res = lock_conn.execute(text("SELECT pg_advisory_unlock(:k)"), {"k": lock_key}).scalar()
                    unlocked_cleanly = bool(res)
                except BaseException as exc:
                    logger.warning("Failed to release PostgreSQL session advisory lock %s: %s", lock_key, exc)
                    unlocked_cleanly = False
                finally:
                    if not unlocked_cleanly:
                        try:
                            lock_conn.invalidate()
                        except BaseException:
                            pass
                    try:
                        lock_conn.close()
                    except BaseException:
                        pass
