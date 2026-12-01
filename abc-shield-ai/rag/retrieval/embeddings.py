"""Embedding generator for regulatory chunks and queries.

Uses sentence-transformers locally with a configurable model (default: all-MiniLM-L6-v2).
If sentence-transformers fails to load on Windows due to Application Control blocking
unsigned SciPy/PyTorch DLLs, and the configured model is all-MiniLM-L6-v2, falls back to
ChromaDB's Microsoft-signed onnxruntime ONNXMiniLM_L6_V2 runtime (identical 384-dim model).
No external API calls are made.
"""

from types import SimpleNamespace
from typing import List, Union
import logging

import numpy as np

logger = logging.getLogger(__name__)

_SUPPORTED_ONNX_MINILM_MODELS = {
    "all-MiniLM-L6-v2",
    "sentence-transformers/all-MiniLM-L6-v2",
}


class _ONNXMiniLMAdapter:
    """Adapter exposing a SentenceTransformer-compatible interface over ONNXMiniLM_L6_V2."""

    def __init__(self, model_name: str = "all-MiniLM-L6-v2"):
        from chromadb.utils.embedding_functions import ONNXMiniLM_L6_V2

        self.model_name = model_name
        self._ef = ONNXMiniLM_L6_V2()
        self.device = SimpleNamespace(type="cpu")

    @staticmethod
    def get_sentence_embedding_dimension() -> int:
        """Return the fixed 384-dimension output size of all-MiniLM-L6-v2."""
        return 384

    def encode(
        self,
        sentences: Union[str, List[str]],
        batch_size: int = 32,
        show_progress_bar: bool = False,
        convert_to_numpy: bool = True,
        normalize_embeddings: bool = True,
    ) -> np.ndarray:
        """Encode single string or batch of strings into L2-normalized 384-dim embeddings."""
        single_input = isinstance(sentences, str)
        batch = [sentences] if single_input else list(sentences)
        if not batch:
            return np.empty((0, 384), dtype=np.float32)

        vectors: List[np.ndarray] = []
        step = max(1, int(batch_size))
        for start in range(0, len(batch), step):
            chunk = batch[start : start + step]
            raw = np.asarray(self._ef(chunk), dtype=np.float32)
            if raw.ndim == 1:
                raw = raw.reshape(1, -1)
            if normalize_embeddings:
                norms = np.linalg.norm(raw, axis=1, keepdims=True)
                norms = np.where(norms == 0.0, 1.0, norms)
                raw = raw / norms
            vectors.append(raw)

        stacked = np.vstack(vectors)
        return stacked[0] if single_input else stacked


class EmbeddingManager:
    """Manages local dense embedding generation using sentence-transformers or signed ONNX fallback."""

    DEFAULT_MODEL_NAME = "all-MiniLM-L6-v2"

    _shared_models = {}
    _shared_backends = {}

    def __init__(self, model_name: str = DEFAULT_MODEL_NAME):
        self.model_name = model_name
        self._model = self._shared_models.get(model_name)
        self.backend_name: str = self._shared_backends.get(model_name, "uninitialized")

    def _get_model(self):
        """Lazy load the embedding model with process-level caching."""
        if self._model is None:
            if self.model_name in self._shared_models:
                self._model = self._shared_models[self.model_name]
                self.backend_name = self._shared_backends.get(self.model_name, "unknown")
                return self._model
            try:
                from sentence_transformers import SentenceTransformer

                logger.info("Loading sentence-transformers model: %s", self.model_name)
                try:
                    self._model = SentenceTransformer(self.model_name, local_files_only=True)
                except (OSError, ValueError, RuntimeError):
                    self._model = SentenceTransformer(self.model_name)
                self.backend_name = "sentence-transformers"
            except (ImportError, OSError) as st_exc:
                if self.model_name in _SUPPORTED_ONNX_MINILM_MODELS:
                    logger.warning(
                        "sentence-transformers failed to load (%s). Activating verified "
                        "Microsoft-signed onnxruntime backend (ONNXMiniLM_L6_V2) for '%s'.",
                        st_exc,
                        self.model_name,
                    )
                    try:
                        self._model = _ONNXMiniLMAdapter(model_name=self.model_name)
                        self.backend_name = "onnxruntime-minilm"
                    except Exception as onnx_exc:
                        raise ImportError(
                            f"Failed to load sentence-transformers ({st_exc}) and ONNX fallback ({onnx_exc}). "
                            "Ensure dependencies are installed and approved under Windows Application Control."
                        ) from st_exc
                else:
                    raise ImportError(
                        f"sentence-transformers is unavailable for model '{self.model_name}': {st_exc}. "
                        "Please verify installation or Windows Application Control approval."
                    ) from st_exc

            self._shared_models[self.model_name] = self._model
            self._shared_backends[self.model_name] = self.backend_name
        return self._model

    @property
    def embedding_dimension(self) -> int:
        """Return the dimension of embeddings produced by this model."""
        model = self._get_model()
        if hasattr(model, "get_embedding_dimension"):
            dim = model.get_embedding_dimension()
        elif hasattr(model, "get_sentence_embedding_dimension"):
            dim = model.get_sentence_embedding_dimension()
        else:
            dim = None

        if dim is None:
            # Fallback test inference
            sample_emb = self.embed_text("test")
            return len(sample_emb)
        return int(dim)

    def embed_text(self, text: str) -> List[float]:
        """Generate embedding vector for a single text string."""
        if not text or not text.strip():
            raise ValueError("Cannot embed empty or whitespace-only text.")
        model = self._get_model()
        embedding = model.encode(text.strip(), convert_to_numpy=True, normalize_embeddings=True)
        return embedding.tolist()

    def embed_texts(self, texts: List[str], batch_size: int = 32) -> List[List[float]]:
        """Generate embeddings for a batch of text strings."""
        if not texts:
            return []
        cleaned_texts = [t.strip() if t and t.strip() else " " for t in texts]
        model = self._get_model()
        embeddings = model.encode(
            cleaned_texts,
            batch_size=batch_size,
            show_progress_bar=False,
            convert_to_numpy=True,
            normalize_embeddings=True,
        )
        return [emb.tolist() for emb in embeddings]
