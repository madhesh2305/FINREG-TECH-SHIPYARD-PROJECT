"""Persistent SQLite purge-fence registry and nonce replay guard for tenant lifecycle.

Maintains monotonic per-project purge fence epochs (`fence_epoch`) across service
restarts and thread-safe nonce replay protection for signed internal backend requests.
"""

from __future__ import annotations

from datetime import datetime, timezone
import logging
from pathlib import Path
import sqlite3
import threading
from typing import Dict, Optional

logger = logging.getLogger(__name__)


class PurgeFenceError(RuntimeError):
    """Raised when reading or writing the purge-fence registry fails."""


class StalePurgeFenceError(ValueError):
    """Raised when a request carries a fence_epoch older than the registered purge epoch."""


class PurgeFenceRegistry:
    """Thread-safe SQLite store for project purge fences and internal replay nonces."""

    def __init__(self, db_path: Path):
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._project_locks: Dict[str, threading.Lock] = {}
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=30.0, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        return conn

    def _init_db(self) -> None:
        with self._lock:
            try:
                with self._connect() as conn:
                    conn.execute(
                        """
                        CREATE TABLE IF NOT EXISTS project_purge_fences (
                            project_id TEXT PRIMARY KEY,
                            fence_epoch INTEGER NOT NULL,
                            verified_user_id TEXT NULL,
                            last_chunks_deleted INTEGER NOT NULL DEFAULT 0,
                            updated_at TEXT NOT NULL
                        )
                        """
                    )
                    conn.execute(
                        """
                        CREATE TABLE IF NOT EXISTS internal_nonce_replay (
                            nonce_key TEXT PRIMARY KEY,
                            expires_at INTEGER NOT NULL
                        )
                        """
                    )
                    conn.execute(
                        """
                        CREATE INDEX IF NOT EXISTS idx_nonce_expires
                        ON internal_nonce_replay (expires_at)
                        """
                    )
                    conn.commit()
            except sqlite3.Error as exc:
                raise PurgeFenceError(f"Failed to initialize purge-fence SQLite store: {exc}") from exc

    def get_project_lock(self, project_id: str) -> threading.Lock:
        """Return a dedicated re-entrant-safe per-project lock for serialized purge operations."""
        clean_pid = project_id.strip()
        with self._lock:
            lock = self._project_locks.get(clean_pid)
            if lock is None:
                lock = threading.Lock()
                self._project_locks[clean_pid] = lock
            return lock

    def get_fence_epoch(self, project_id: str) -> Optional[int]:
        """Return the highest registered purge fence_epoch for project_id, or None."""
        clean_pid = project_id.strip() if isinstance(project_id, str) else ""
        if not clean_pid:
            return None
        with self._lock:
            try:
                with self._connect() as conn:
                    row = conn.execute(
                        "SELECT fence_epoch FROM project_purge_fences WHERE project_id = ?",
                        (clean_pid,),
                    ).fetchone()
                    return int(row["fence_epoch"]) if row is not None else None
            except sqlite3.Error as exc:
                raise PurgeFenceError(
                    f"Failed to read purge fence epoch for project_id='{clean_pid}': {exc}"
                ) from exc

    def ensure_epoch_not_stale(self, project_id: str, fence_epoch: int) -> Optional[int]:
        """Raise StalePurgeFenceError if fence_epoch < registered epoch; return registered epoch."""
        clean_pid = project_id.strip() if isinstance(project_id, str) else ""
        if not clean_pid:
            raise ValueError("project_id must be a non-empty string.")
        if isinstance(fence_epoch, bool) or not isinstance(fence_epoch, int) or fence_epoch < 0:
            raise ValueError("fence_epoch must be a non-negative integer.")

        current = self.get_fence_epoch(clean_pid)
        if current is not None and fence_epoch < current:
            raise StalePurgeFenceError(
                f"STALE_AUTHORIZATION_EPOCH: fence_epoch {fence_epoch} is older than registered purge fence {current} "
                f"for project '{clean_pid}'."
            )
        return current

    def register_purge_fence(
        self,
        project_id: str,
        fence_epoch: int,
        verified_user_id: Optional[str] = None,
        chunks_deleted: int = 0,
    ) -> int:
        """Atomically verify non-stale fence_epoch and persist monotonic purge fence for project_id."""
        clean_pid = project_id.strip() if isinstance(project_id, str) else ""
        if not clean_pid:
            raise ValueError("project_id must be a non-empty string.")
        if isinstance(fence_epoch, bool) or not isinstance(fence_epoch, int) or fence_epoch < 0:
            raise ValueError("fence_epoch must be a non-negative integer.")

        now_iso = datetime.now(timezone.utc).isoformat()
        with self._lock:
            try:
                with self._connect() as conn:
                    row = conn.execute(
                        "SELECT fence_epoch FROM project_purge_fences WHERE project_id = ?",
                        (clean_pid,),
                    ).fetchone()
                    if row is not None:
                        existing = int(row["fence_epoch"])
                        if fence_epoch < existing:
                            raise StalePurgeFenceError(
                                f"STALE_AUTHORIZATION_EPOCH: fence_epoch {fence_epoch} is older than registered "
                                f"purge fence {existing} for project '{clean_pid}'."
                            )
                        new_epoch = max(existing, fence_epoch)
                        conn.execute(
                            """
                            UPDATE project_purge_fences
                            SET fence_epoch = ?,
                                verified_user_id = ?,
                                last_chunks_deleted = ?,
                                updated_at = ?
                            WHERE project_id = ?
                            """,
                            (new_epoch, verified_user_id, int(chunks_deleted), now_iso, clean_pid),
                        )
                    else:
                        new_epoch = fence_epoch
                        conn.execute(
                            """
                            INSERT INTO project_purge_fences (
                                project_id, fence_epoch, verified_user_id, last_chunks_deleted, updated_at
                            ) VALUES (?, ?, ?, ?, ?)
                            """,
                            (clean_pid, new_epoch, verified_user_id, int(chunks_deleted), now_iso),
                        )
                    conn.commit()
                    return new_epoch
            except StalePurgeFenceError:
                raise
            except sqlite3.Error as exc:
                raise PurgeFenceError(
                    f"Failed to register purge fence for project_id='{clean_pid}': {exc}"
                ) from exc

    def check_and_record_nonce(
        self,
        service_id: str,
        key_id: str,
        nonce: str,
        now_ts: int,
        ttl_seconds: int = 300,
    ) -> bool:
        """Atomically reject replayed nonces within ttl_seconds and record fresh nonces.

        Returns True if the nonce is fresh and recorded; False if replayed.
        """
        nonce_key = f"{service_id}:{key_id}:{nonce}"
        expires_at = int(now_ts) + max(1, int(ttl_seconds))
        with self._lock:
            try:
                with self._connect() as conn:
                    conn.execute(
                        "DELETE FROM internal_nonce_replay WHERE expires_at < ?",
                        (int(now_ts),),
                    )
                    existing = conn.execute(
                        "SELECT expires_at FROM internal_nonce_replay WHERE nonce_key = ?",
                        (nonce_key,),
                    ).fetchone()
                    if existing is not None and int(existing["expires_at"]) >= int(now_ts):
                        return False
                    conn.execute(
                        """
                        INSERT OR REPLACE INTO internal_nonce_replay (nonce_key, expires_at)
                        VALUES (?, ?)
                        """,
                        (nonce_key, expires_at),
                    )
                    conn.commit()
                    return True
            except sqlite3.Error as exc:
                raise PurgeFenceError(f"Failed to persist nonce replay state: {exc}") from exc
