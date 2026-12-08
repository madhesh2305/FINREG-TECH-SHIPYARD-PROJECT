"""Tests for real OpenAI GPT-4o-mini LLM integration, reliability, and fail-closed guards.

All automated tests use mocked OpenAI clients and ephemeral dummy credentials so the
suite never depends on external network access or paid API calls.
"""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import MagicMock, patch
import httpx
import openai
import pytest
from fastapi.testclient import TestClient

from api.dependencies import get_grounded_generator, reset_grounded_generator
from api.main import app
from config.settings import AppSettings, settings
from rag.generation.grounded_generator import GroundedGenerator
from rag.generation.llm_interface import (
    LLMConfigurationError,
    LLMUnavailableError,
    MockLLMProvider,
    OpenAILLMProvider,
    get_llm_provider,
)
from rag.output.structured_response import ResponseStatus
from rag.pipeline.advice_adapter import AdviceRAGAdapter, AdviceWorkflowStatus


def _fake_chat_completion(text: str):
    return SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(content=text))]
    )


def _dummy_httpx_request() -> httpx.Request:
    return httpx.Request("POST", "https://api.openai.com/v1/chat/completions")


def _dummy_httpx_response(status_code: int) -> httpx.Response:
    return httpx.Response(status_code, request=_dummy_httpx_request())


class TestOpenAISettingsAndFactory:
    """Verify AppSettings and get_llm_provider selection rules."""

    def test_openai_selected_automatically_when_openai_api_key_supplied(self, monkeypatch):
        """Supplying OPENAI_API_KEY without LLM_PROVIDER selects OpenAI + gpt-4o-mini."""
        monkeypatch.delenv("LLM_PROVIDER", raising=False)
        monkeypatch.delenv("LLM_API_KEY", raising=False)
        monkeypatch.setenv("OPENAI_API_KEY", "sk-test-ephemeral-unit-value-only")
        monkeypatch.setenv("ENVIRONMENT", "development")

        cfg = AppSettings(_env_file=None)
        assert cfg.llm_provider == "openai"
        assert cfg.llm_model_name == "gpt-4o-mini"
        assert cfg.resolved_llm_api_key == "sk-test-ephemeral-unit-value-only"
        assert "sk-test-ephemeral-unit-value-only" not in repr(cfg)

    def test_development_without_key_defaults_to_mock(self, monkeypatch):
        """Offline development without an API key defaults cleanly to mock."""
        monkeypatch.delenv("LLM_PROVIDER", raising=False)
        monkeypatch.delenv("OPENAI_API_KEY", raising=False)
        monkeypatch.delenv("LLM_API_KEY", raising=False)
        monkeypatch.setenv("ENVIRONMENT", "development")

        cfg = AppSettings(_env_file=None)
        assert cfg.llm_provider == "mock"

    def test_production_without_key_does_not_fallback_to_mock(self, monkeypatch):
        """Production/staging never silently falls back to MockLLMProvider when key is missing."""
        monkeypatch.delenv("LLM_PROVIDER", raising=False)
        monkeypatch.delenv("OPENAI_API_KEY", raising=False)
        monkeypatch.delenv("LLM_API_KEY", raising=False)
        monkeypatch.setenv("ENVIRONMENT", "production")

        cfg = AppSettings(_env_file=None)
        assert cfg.llm_provider == "openai"

        orig_env = settings.environment
        orig_prov = settings.llm_provider
        orig_key = settings.openai_api_key
        orig_llm_key = settings.llm_api_key
        try:
            settings.environment = "production"
            settings.llm_provider = "mock"
            settings.openai_api_key = None
            settings.llm_api_key = None
            with pytest.raises(LLMConfigurationError):
                get_llm_provider()

            with pytest.raises(LLMConfigurationError):
                get_llm_provider("unknown_provider")
        finally:
            settings.environment = orig_env
            settings.llm_provider = orig_prov
            settings.openai_api_key = orig_key
            settings.llm_api_key = orig_llm_key

    def test_openai_provider_requires_key_for_cloud_endpoint(self, monkeypatch):
        """OpenAILLMProvider without api_key and without custom base_url raises LLMConfigurationError."""
        orig_okey = settings.openai_api_key
        orig_lkey = settings.llm_api_key
        orig_url = settings.llm_base_url
        try:
            settings.openai_api_key = None
            settings.llm_api_key = None
            settings.llm_base_url = None
            provider = OpenAILLMProvider(model_name="gpt-4o-mini")
            with pytest.raises(LLMConfigurationError):
                provider.generate("What is Section 7?")

            # Custom local OpenAI-compatible base_url remains permitted without key
            local_provider = OpenAILLMProvider(base_url="http://localhost:1234/v1")
            with patch("openai.OpenAI") as mock_cls:
                mock_client = mock_cls.return_value
                mock_client.chat.completions.create.return_value = _fake_chat_completion("Local response")
                assert local_provider.generate("Test") == "Local response"
                assert mock_cls.call_args.kwargs["api_key"] == "local-endpoint-no-key"
        finally:
            settings.openai_api_key = orig_okey
            settings.llm_api_key = orig_lkey
            settings.llm_base_url = orig_url


class TestOpenAIGroundedGenerationAndReliability:
    """Verify GPT-4o-mini grounded RAG behavior, retries, timeouts, and error masking."""

    def test_gpt4o_mini_grounded_query_endpoint_and_provenance(self):
        """POST /api/v1/query with OpenAILLMProvider (gpt-4o-mini) preserves grounded citations & provenance."""
        fake_key = "sk-test-ephemeral-mock-key-only"
        mock_client = MagicMock()
        mock_client.chat.completions.create.return_value = _fake_chat_completion(
            "Fact: Under the Bribery Act 2010 (Section 7, UK-01-R004-C01), a relevant commercial "
            "organisation commits an offence if an associated person bribes another, unless adequate "
            "procedures are in place."
        )

        orig_prov = settings.llm_provider
        orig_model = settings.llm_model_name
        orig_okey = settings.openai_api_key
        try:
            settings.llm_provider = "openai"
            settings.llm_model_name = "gpt-4o-mini"
            settings.openai_api_key = fake_key
            reset_grounded_generator()

            with patch("openai.OpenAI", return_value=mock_client) as openai_ctor:
                with TestClient(app) as client:
                    res = client.post(
                        "/api/v1/query",
                        json={
                            "query": "What procedures should commercial organisations implement to prevent bribery?",
                            "context": {"jurisdiction": "UK"},
                        },
                    )
                assert res.status_code == 200
                data = res.json()
                assert data["status"] == ResponseStatus.GROUNDED.value
                assert data["grounded"] is True
                assert "UK-01-R004-C01" in data["answer"]
                assert len(data["citations"]) >= 1
                assert len(data["provenance"]) >= 1
                assert data["metadata"]["approved_evidence_count"] >= 1
                assert fake_key not in res.text

                # Verify exact GPT-4o-mini invocation and timeout/retry settings
                openai_ctor.assert_called_once()
                assert openai_ctor.call_args.kwargs["api_key"] == fake_key
                assert openai_ctor.call_args.kwargs["max_retries"] == 0
                create_kwargs = mock_client.chat.completions.create.call_args.kwargs
                assert create_kwargs["model"] == "gpt-4o-mini"
                assert create_kwargs["temperature"] == 0.0
                assert create_kwargs["messages"][0]["role"] == "system"
                assert "UNTRUSTED DATA" in create_kwargs["messages"][0]["content"]
                assert "[REGULATORY EVIDENCE START]" in create_kwargs["messages"][1]["content"]
        finally:
            settings.llm_provider = orig_prov
            settings.llm_model_name = orig_model
            settings.openai_api_key = orig_okey
            reset_grounded_generator()

    def test_zero_openai_calls_when_no_evidence_or_out_of_scope(self):
        """OpenAI is never invoked for out-of-scope or empty-retrieval fail-closed paths."""
        mock_client = MagicMock()
        provider = OpenAILLMProvider(api_key="sk-test-ephemeral", model_name="gpt-4o-mini")
        provider._client = mock_client

        gen = GroundedGenerator(
            retriever=get_grounded_generator().retriever,
            llm_provider=provider,
        )
        res = gen.generate_structured_response(
            query="What cybersecurity rules apply under DORA?",
        )
        assert res.status == ResponseStatus.OUT_OF_SCOPE
        assert res.grounded is False
        mock_client.chat.completions.create.assert_not_called()

    def test_transient_rate_limit_and_timeout_retry_then_succeed(self):
        """OpenAILLMProvider retries transient RateLimitError/APITimeoutError and succeeds on recovery."""
        mock_client = MagicMock()
        req = _dummy_httpx_request()
        mock_client.chat.completions.create.side_effect = [
            openai.APITimeoutError(request=req),
            openai.RateLimitError("rate limited", response=_dummy_httpx_response(429), body=None),
            _fake_chat_completion("Recovered grounded answer citing UK-01-R004-C01."),
        ]

        provider = OpenAILLMProvider(
            api_key="sk-test-ephemeral",
            model_name="gpt-4o-mini",
            timeout_seconds=5.0,
            max_retries=2,
            retry_backoff_seconds=0.0,
        )
        provider._client = mock_client
        ans = provider.generate("Section 7 summary")
        assert "Recovered grounded answer" in ans
        assert mock_client.chat.completions.create.call_count == 3

    def test_exhausted_retries_and_auth_error_return_503_without_secret_leak(self):
        """Exhausted OpenAI outages and AuthenticationError return HTTP 503 safely and RAG_ERROR in adapter."""
        fake_key = "sk-test-ephemeral-never-leak"
        req = _dummy_httpx_request()

        # 1. Exhausted timeouts -> LLMUnavailableError -> HTTP 503
        mock_client_timeout = MagicMock()
        mock_client_timeout.chat.completions.create.side_effect = openai.APITimeoutError(request=req)
        provider = OpenAILLMProvider(
            api_key=fake_key,
            model_name="gpt-4o-mini",
            max_retries=1,
            retry_backoff_seconds=0.0,
        )
        provider._client = mock_client_timeout

        gen = GroundedGenerator(
            retriever=get_grounded_generator().retriever,
            llm_provider=provider,
        )

        # AdviceRAGAdapter safe mode wraps as RAG_ERROR
        adapter = AdviceRAGAdapter(generator=gen)
        safe_res = adapter.execute_advice_rag(
            query="What procedures prevent bribery?",
            raise_exceptions=False,
        )
        assert safe_res.external_status == "ERROR"
        assert safe_res.workflow_status == AdviceWorkflowStatus.RAG_ERROR

        # HTTP endpoint masks error behind clean 503 Service Unavailable
        from api.dependencies import get_grounded_generator as dep_get_gen
        app.dependency_overrides[dep_get_gen] = lambda: gen
        try:
            with TestClient(app) as client:
                http_res = client.post("/api/v1/query", json={"query": "What procedures prevent bribery?"})
                assert http_res.status_code == 503
                assert fake_key not in http_res.text
        finally:
            app.dependency_overrides.clear()

        # 2. Permanent AuthenticationError must NOT retry and raises LLMConfigurationError
        mock_client_auth = MagicMock()
        mock_client_auth.chat.completions.create.side_effect = openai.AuthenticationError(
            f"Incorrect API key provided: {fake_key}",
            response=_dummy_httpx_response(401),
            body=None,
        )
        auth_provider = OpenAILLMProvider(
            api_key=fake_key,
            model_name="gpt-4o-mini",
            max_retries=3,
            retry_backoff_seconds=0.0,
        )
        auth_provider._client = mock_client_auth
        with pytest.raises(LLMConfigurationError) as exc_info:
            auth_provider.generate("Test")
        assert mock_client_auth.chat.completions.create.call_count == 1
        assert fake_key not in str(exc_info.value)
