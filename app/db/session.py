import os
import re
from typing import Generator
from urllib.parse import unquote
from sqlalchemy import create_engine, event
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker, Session
from app.core.config import settings

_DSN_CREDENTIAL_RE = re.compile(
    r"([a-zA-Z][a-zA-Z0-9+.-]*://[^:\s/@'\"]+:)([^@\s/'\"]+)(@)"
)
_KV_PASSWORD_RE = re.compile(r"(?i)(\bpassword\s*=\s*)([^\s,;'\"]+)")


def redact_db_url(raw_url: str) -> str:
    """Return a safe database URL with any embedded password masked."""
    if not raw_url:
        return ""
    try:
        parsed = make_url(raw_url)
        if parsed.database and "%20" in parsed.database:
            parsed = parsed.set(database=unquote(parsed.database))
        return parsed.render_as_string(hide_password=True)
    except Exception:
        return _DSN_CREDENTIAL_RE.sub(r"\1***\3", str(raw_url))


def sanitize_db_error(err_or_msg: object) -> str:
    """Scrub embedded DSN or key=value database passwords from exception messages."""
    msg = str(err_or_msg or "")
    msg = _DSN_CREDENTIAL_RE.sub(r"\1***\3", msg)
    msg = _KV_PASSWORD_RE.sub(r"\1***", msg)
    return msg

SCHEMAS = [
    "identity",
    "project_management",
    "advisor_management",
    "regulatory",
    "advice",
    "ai",
    "decision",
    "readiness",
    "audit",
    "reporting",
]

def create_db_engine():
    """Create SQLAlchemy engine with appropriate dialect settings."""
    url = settings.DATABASE_URL
    is_sqlite = url.startswith("sqlite")
    
    if is_sqlite:
        engine = create_engine(
            url,
            connect_args={"check_same_thread": False}
        )
        
        @event.listens_for(engine, "connect")
        def attach_sqlite_schemas(dbapi_connection, connection_record):
            cursor = dbapi_connection.cursor()
            for schema in SCHEMAS:
                cursor.execute(f"ATTACH DATABASE ':memory:' AS {schema}")
            cursor.close()
            
        return engine
    else:
        try:
            parsed_url = make_url(url)
            if parsed_url.database and "%20" in parsed_url.database:
                parsed_url = parsed_url.set(database=unquote(parsed_url.database))
            engine = create_engine(
                parsed_url,
                pool_pre_ping=True,
                pool_size=10,
                max_overflow=20
            )
            # Test connection
            with engine.connect() as conn:
                pass
            return engine
        except Exception as e:
            safe_err = sanitize_db_error(e)
            safe_url = redact_db_url(url)
            # Check if explicit SQLite fallback is requested via environment
            if os.getenv("ALLOW_SQLITE_FALLBACK", "false").lower() == "true":
                print(
                    f"[DB Warning] Could not connect to PostgreSQL ({safe_err}). "
                    "Using SQLite fallback per ALLOW_SQLITE_FALLBACK=true."
                )
                engine = create_engine(
                    settings.SQLITE_FALLBACK_URL,
                    connect_args={"check_same_thread": False}
                )
                sqlite_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".sqlite_data"))
                os.makedirs(sqlite_dir, exist_ok=True)
                @event.listens_for(engine, "connect")
                def attach_sqlite_schemas(dbapi_connection, connection_record):
                    cursor = dbapi_connection.cursor()
                    for schema in SCHEMAS:
                        db_path = os.path.join(sqlite_dir, f"{schema}.db").replace("\\", "/")
                        cursor.execute(f"ATTACH DATABASE '{db_path}' AS {schema}")
                    cursor.close()
                return engine
            else:
                raise RuntimeError(
                    f"FATAL: PostgreSQL connection failed for '{safe_url}'. "
                    f"Error: {safe_err}. Silent SQLite fallback is strictly disabled to guarantee data persistence."
                )

engine = create_db_engine()
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

def get_db() -> Generator[Session, None, None]:
    """Dependency that yields a database session per request."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
