import asyncio
from contextlib import asynccontextmanager
import logging
from fastapi import FastAPI, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.core.config import settings
from app.api.v1.router import api_v1_router

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("finregtech_shipyard")

is_production = settings.ENVIRONMENT.lower() == "production"


def run_pending_rag_reconciliation_cycle() -> dict:
    """Execute one pending vector-revocation reconciliation pass using dynamic SessionLocal lookup."""
    import app.db.session as db_session_module
    from app.security.rag_gateway_guard import reconcile_pending_rag_revocations
    from app.services.rag_service import get_rag_service_client

    db = db_session_module.SessionLocal()
    try:
        return reconcile_pending_rag_revocations(db, get_rag_service_client())
    finally:
        db.close()


async def _rag_reconciliation_loop() -> None:
    """Periodic non-blocking reconciler loop with bounded exponential backoff on failures."""
    base_interval = max(1, int(getattr(settings, "RAG_RECONCILER_INTERVAL_SECONDS", 15)))
    max_backoff = max(base_interval, int(getattr(settings, "RAG_RECONCILER_MAX_BACKOFF_SECONDS", 300)))
    backoff = base_interval

    # Immediate startup pass (after HTTP readiness yields) without blocking app boot indefinitely
    while True:
        try:
            summary = await asyncio.to_thread(run_pending_rag_reconciliation_cycle)
            if int(summary.get("failed", 0)) > 0:
                wait_s = backoff
                backoff = min(max_backoff, max(base_interval, backoff * 2))
            else:
                backoff = base_interval
                wait_s = base_interval
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("Pending RAG revocation reconciliation cycle failed: %s", exc)
            wait_s = backoff
            backoff = min(max_backoff, max(base_interval, backoff * 2))

        try:
            await asyncio.sleep(wait_s)
        except asyncio.CancelledError:
            raise


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Manage background pending-revocation reconciliation outside test environments."""
    reconciler_task = None
    env_name = (settings.ENVIRONMENT or "").strip().lower()
    if getattr(settings, "RAG_RECONCILER_ENABLED", True) and env_name != "test":
        reconciler_task = asyncio.create_task(_rag_reconciliation_loop())
        logger.info("Started background pending RAG revocation reconciler loop.")

    try:
        yield
    finally:
        if reconciler_task is not None:
            reconciler_task.cancel()
            try:
                await reconciler_task
            except asyncio.CancelledError:
                pass


app = FastAPI(
    title=settings.PROJECT_NAME,
    description="Enterprise-grade non-production backend for FinRegTech Shipyard – FCC Project Cockpit (Week 4 MVP). Implements strict role-based access control, PostgreSQL multi-schema persistence, and grounded regulatory intelligence.",
    version="0.4.0",
    docs_url=None if is_production else "/docs",
    redoc_url=None if is_production else "/redoc",
    openapi_url=None if is_production else "/openapi.json",
    lifespan=lifespan,
)

# CORS Configuration for Harshini's Next.js/React frontend
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Security Headers Middleware (Phase 1 Hardening)
@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "geolocation=(), microphone=(), camera=()"
    if request.url.scheme == "https":
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    return response

# Custom Exception Handlers
@app.exception_handler(StarletteHTTPException)
async def http_exception_handler(request: Request, exc: StarletteHTTPException):
    return JSONResponse(
        status_code=exc.status_code,
        content={"detail": exc.detail},
        headers=getattr(exc, "headers", None),
    )

@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError):
    errors = []
    for err in exc.errors():
        errors.append({
            "loc": [str(x) for x in err.get("loc", [])],
            "msg": err.get("msg", ""),
            "type": err.get("type", "")
        })
    return JSONResponse(
        status_code=getattr(status, "HTTP_422_UNPROCESSABLE_CONTENT", 422),
        content={
            "detail": "Request payload validation failed",
            "errors": errors
        },
    )

@app.exception_handler(Exception)
async def general_exception_handler(request: Request, exc: Exception):
    from app.db.session import sanitize_db_error
    logger.exception("Unhandled server error: %s", sanitize_db_error(exc))
    headers = {}
    origin = request.headers.get("origin")
    if origin and ("*" in settings.CORS_ORIGINS or origin in settings.CORS_ORIGINS):
        headers = {
            "Access-Control-Allow-Origin": origin,
            "Access-Control-Allow-Credentials": "true",
            "Vary": "Origin",
        }
    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={"detail": "An internal server error occurred. Please contact support."},
        headers=headers,
    )

# Root landing endpoint / service index (resolves 404 on http://127.0.0.1:8000)
@app.get("/", tags=["System"], summary="API Root & Service Index")
def api_root():
    is_prod = settings.ENVIRONMENT.lower() == "production"
    return {
        "service": settings.PROJECT_NAME,
        "status": "online",
        "environment": settings.ENVIRONMENT,
        "version": "0.4.0",
        "docs_url": None if is_prod else "/docs",
        "redoc_url": None if is_prod else "/redoc",
        "openapi_url": None if is_prod else "/openapi.json",
        "health_check": "/health",
        "api_v1_base": settings.API_V1_STR
    }

# Health check with real database and RAG microservice connectivity validation
@app.get("/health", tags=["Health"], summary="System Health Check")
def health_check():
    from urllib.parse import unquote
    from sqlalchemy.engine import make_url
    from app.db.session import sanitize_db_error

    db_status = "connected"
    dialect_name = "postgresql"
    database_name = None
    try:
        parsed = make_url(settings.DATABASE_URL)
        dialect_name = parsed.get_backend_name()
        if parsed.database:
            database_name = unquote(parsed.database)
    except Exception:
        pass

    try:
        from app.db.session import engine
        from sqlalchemy import text
        dialect_name = getattr(getattr(engine, "dialect", None), "name", dialect_name)
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
    except Exception as e:
        db_status = f"unreachable: {sanitize_db_error(e)}"

    rag_health = {"status": "unreachable"}
    try:
        from app.services.rag_service import get_rag_service_client
        rag_client = get_rag_service_client()
        rag_health = rag_client.check_health()
    except Exception as e:
        rag_health = {"status": "error", "error": str(e)}

    return {
        "status": "healthy" if db_status == "connected" else "degraded",
        "service": settings.PROJECT_NAME,
        "environment": settings.ENVIRONMENT,
        "version": "0.4.0",
        "database": {
            "dialect": dialect_name,
            "database_name": database_name,
            "status": db_status,
        },
        "rag_service": rag_health,
    }

# Include API v1 Router
app.include_router(api_v1_router, prefix=settings.API_V1_STR)

# Mount OpenAPI JSON also under /api/v1/openapi.json for compatibility (disabled in production)
@app.get("/api/v1/openapi.json", include_in_schema=False)
def api_v1_openapi():
    if settings.ENVIRONMENT.lower() == "production":
        raise StarletteHTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="OpenAPI documentation is disabled in production."
        )
    return app.openapi()
