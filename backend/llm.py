"""Thin wrapper around the Google Gemini API (google-genai SDK) for JSON image prompts."""

from __future__ import annotations

import json
import logging
import os
import re
import time
from pathlib import Path
from typing import Any, Callable

import httpx
from dotenv import load_dotenv
from google import genai
from google.genai import errors, types

logger = logging.getLogger(__name__)

# Status codes safe to retry transiently (rate limits + gateway/server hiccups).
_RETRYABLE_STATUS_CODES = {408, 429, 500, 502, 503, 504}
_MAX_RETRY_AFTER_S = 30.0
_PACKAGE_DIR = Path(__file__).resolve().parent
_REPO_ROOT = _PACKAGE_DIR.parent
_SECRET_QUERY_RE = re.compile(r"([?&](?:key|api_key)=)[^&\s]+", re.IGNORECASE)


def _redact_secrets(text: str) -> str:
    """Strip any URL query API key from exception strings before logging or raising."""
    return _SECRET_QUERY_RE.sub(r"\1[REDACTED]", text)


class LLMError(Exception):
    """Base exception for all Gemini wrapper failures."""


class LLMConfigError(LLMError):
    """Raised when required .env configuration (API key or model) is missing."""


class LLMTimeoutError(LLMError):
    """Raised when Gemini requests time out after all retries."""


class LLMRateLimitError(LLMError):
    """Raised when Gemini returns 429 rate-limit errors after all retries."""


class LLMResponseError(LLMError):
    """Raised when Gemini returns empty or invalid JSON."""


def _candidate_env_paths() -> list[Path]:
    """Search cwd and backend/.env / repo .env without duplicates."""
    candidates = [
        Path.cwd() / ".env",
        Path.cwd() / "backend" / ".env",
        _PACKAGE_DIR / ".env",
        _REPO_ROOT / ".env",
    ]
    unique: list[Path] = []
    for path in candidates:
        resolved = path.resolve()
        if resolved not in unique:
            unique.append(resolved)
    return unique


def _load_env_file() -> None:
    """Load LLM env vars via python-dotenv without overriding shell env vars or logging secrets."""
    for env_path in _candidate_env_paths():
        if env_path.is_file():
            # override=False preserves process env vars and fills missing keys from backend/.env.
            load_dotenv(dotenv_path=env_path, override=False)


def load_llm_config() -> tuple[str, str]:
    """Read LLM_API_KEY and LLM_MODEL from .env / environment; never hardcode defaults."""
    _load_env_file()
    api_key = os.getenv("LLM_API_KEY", "").strip()
    model = os.getenv("LLM_MODEL", "").strip()
    missing = [
        name
        for name, val in (("LLM_API_KEY", api_key), ("LLM_MODEL", model))
        if not val
    ]
    if missing:
        raise LLMConfigError(
            f"Missing required environment variable(s): {', '.join(missing)}. "
            "Set them in .env before calling the LLM."
        )
    return api_key, model


def _build_client(api_key: str, timeout_s: float) -> genai.Client:
    """Create a GenAI client with explicit ms timeout and SDK retries disabled.

    google-genai HttpOptions.timeout expects milliseconds, and its default retry_options
    performs up to 5 internal retries; setting attempts=1 keeps retry/429 backoff
    explicit and predictable in this wrapper.
    """
    timeout_ms = max(1, int(timeout_s * 1000))
    http_options = types.HttpOptions(
        timeout=timeout_ms,
        retry_options=types.HttpRetryOptions(attempts=1),
    )
    return genai.Client(api_key=api_key, http_options=http_options)


def _strip_code_fences(text: str) -> str:
    """Remove optional ```json ... ``` wrappers if a model emits fenced JSON."""
    cleaned = text.strip()
    if not cleaned.startswith("```"):
        return cleaned
    lines = cleaned.splitlines()
    if lines and lines[0].startswith("```"):
        lines = lines[1:]
    if lines and lines[-1].strip() == "```":
        lines = lines[:-1]
    return "\n".join(lines).strip()


def _parse_json_object(raw_text: str | None) -> dict[str, Any]:
    """Parse Gemini response text and ensure the top-level value is a JSON object."""
    if not raw_text or not raw_text.strip():
        raise LLMResponseError("Gemini returned an empty response instead of JSON.")
    cleaned = _strip_code_fences(raw_text)
    try:
        parsed = json.loads(cleaned)
    except json.JSONDecodeError as exc:
        raise LLMResponseError(f"Gemini returned invalid JSON: {exc}") from exc
    if not isinstance(parsed, dict):
        raise LLMResponseError(
            f"Expected JSON object from Gemini, got {type(parsed).__name__}."
        )
    return parsed


def _extract_retry_after(err: errors.APIError) -> float | None:
    """Read numeric Retry-After header from an APIError response if available."""
    response = getattr(err, "response", None)
    headers = getattr(response, "headers", None)
    if not headers:
        return None
    raw_value = headers.get("Retry-After") or headers.get("retry-after")
    if not raw_value:
        return None
    try:
        seconds = float(raw_value)
    except (TypeError, ValueError):
        return None
    return max(0.5, min(seconds, _MAX_RETRY_AFTER_S))


def _is_rate_limit_error(err: errors.APIError) -> bool:
    """Detect HTTP 429 / RESOURCE_EXHAUSTED rate-limit errors."""
    status = (err.status or "").upper()
    msg = (err.message or str(err)).upper()
    return err.code == 429 or "RESOURCE_EXHAUSTED" in status or "429" in msg


def _is_timeout_exception(exc: BaseException) -> bool:
    """Identify Python/httpx timeout errors across SDK transport layers."""
    if isinstance(exc, (TimeoutError, httpx.TimeoutException)):
        return True
    return "timed out" in str(exc).lower() or "timeout" in str(exc).lower()


def _compute_backoff(
    attempt: int,
    *,
    is_rate_limit: bool,
    base_delay_s: float,
    rate_limit_delay_s: float,
    retry_after_s: float | None = None,
) -> float:
    """Compute exponential backoff delay, giving 429 errors longer cooldowns."""
    if is_rate_limit:
        if retry_after_s is not None:
            return retry_after_s
        return min(rate_limit_delay_s * (2**attempt), _MAX_RETRY_AFTER_S)
    return base_delay_s * (2**attempt)


def _resolve_client_and_model(
    *,
    timeout_s: float,
    client: Any | None,
) -> tuple[Any, str]:
    """Load model name and build a GenAI client when one is not injected."""
    if client is None:
        api_key, model = load_llm_config()
        return _build_client(api_key=api_key, timeout_s=timeout_s), model

    _load_env_file()
    model = os.getenv("LLM_MODEL", "").strip()
    if not model:
        raise LLMConfigError("Missing required environment variable: LLM_MODEL.")
    return client, model


def _generate_json_contents(
    contents: list[Any] | str,
    *,
    timeout_s: float = 20.0,
    max_retries: int = 2,
    base_delay_s: float = 1.0,
    rate_limit_delay_s: float = 3.0,
    temperature: float = 0.1,
    response_schema: Any = None,
    client: Any | None = None,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> dict[str, Any]:
    """Execute a Gemini JSON-mode call with explicit timeout, 2 retries, and 429 cooldown."""
    resolved_client, model = _resolve_client_and_model(
        timeout_s=timeout_s,
        client=client,
    )

    config_kwargs: dict[str, Any] = {
        "response_mime_type": "application/json",
        "temperature": temperature,
    }
    if response_schema is not None:
        config_kwargs["response_schema"] = response_schema
    config = types.GenerateContentConfig(**config_kwargs)

    last_error: LLMError | None = None
    total_attempts = max(1, 1 + max_retries)

    for attempt in range(total_attempts):
        try:
            response = resolved_client.models.generate_content(
                model=model,
                contents=contents,
                config=config,
            )
            return _parse_json_object(getattr(response, "text", None))

        except errors.APIError as err:
            is_429 = _is_rate_limit_error(err)
            retryable = is_429 or (err.code in _RETRYABLE_STATUS_CODES)
            safe_detail = _redact_secrets(str(err.message or err))

            if is_429:
                last_error = LLMRateLimitError(
                    f"Gemini rate limit exceeded (429 {err.status or ''}): {safe_detail}"
                )
            else:
                last_error = LLMError(
                    f"Gemini API error ({err.code} {err.status or ''}): {safe_detail}"
                )

            if not retryable or attempt >= total_attempts - 1:
                raise last_error from err

            delay = _compute_backoff(
                attempt,
                is_rate_limit=is_429,
                base_delay_s=base_delay_s,
                rate_limit_delay_s=rate_limit_delay_s,
                retry_after_s=_extract_retry_after(err) if is_429 else None,
            )
            logger.warning(
                "Gemini API call failed (code=%s, attempt %d/%d); retrying in %.2fs",
                err.code,
                attempt + 1,
                total_attempts,
                delay,
            )
            sleep_fn(delay)

        except LLMResponseError as err:
            last_error = err
            if attempt >= total_attempts - 1:
                raise
            delay = _compute_backoff(
                attempt,
                is_rate_limit=False,
                base_delay_s=base_delay_s,
                rate_limit_delay_s=rate_limit_delay_s,
            )
            logger.warning(
                "Malformed JSON from Gemini (attempt %d/%d): %s; retrying in %.2fs",
                attempt + 1,
                total_attempts,
                err,
                delay,
            )
            sleep_fn(delay)

        except Exception as exc:
            safe_exc = _redact_secrets(str(exc))
            if _is_timeout_exception(exc):
                last_error = LLMTimeoutError(
                    f"Gemini API responded slowly and timed out after {timeout_s:.1f}s "
                    f"({total_attempts} attempt(s)): {safe_exc}"
                )
            elif isinstance(exc, (httpx.HTTPError, ConnectionError, OSError)):
                last_error = LLMError(f"Network error calling Gemini: {safe_exc}")
            else:
                # Unknown programming/input error: fail loudly instead of retrying blindly.
                raise LLMError(f"Unexpected error calling Gemini: {safe_exc}") from exc

            if attempt >= total_attempts - 1:
                raise last_error from exc

            delay = _compute_backoff(
                attempt,
                is_rate_limit=False,
                base_delay_s=base_delay_s,
                rate_limit_delay_s=rate_limit_delay_s,
            )
            logger.warning(
                "Transient error calling Gemini (attempt %d/%d): %s; retrying in %.2fs",
                attempt + 1,
                total_attempts,
                safe_exc,
                delay,
            )
            sleep_fn(delay)

    # Defensive fallback; loop above always returns or raises on the final attempt.
    raise last_error or LLMError("Gemini call failed for an unknown reason.")


def generate_json_from_image(
    image_bytes: bytes,
    mime_type: str,
    prompt: str,
    *,
    timeout_s: float = 20.0,
    max_retries: int = 2,
    base_delay_s: float = 1.0,
    rate_limit_delay_s: float = 3.0,
    temperature: float = 0.1,
    response_schema: Any = None,
    client: Any | None = None,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> dict[str, Any]:
    """Send image bytes and prompt to Gemini in JSON mode and return a parsed dict."""
    if not image_bytes:
        raise ValueError("image_bytes must be non-empty.")
    if not mime_type or "/" not in mime_type:
        raise ValueError(f"Invalid mime_type: {mime_type!r}")
    if not prompt or not prompt.strip():
        raise ValueError("prompt must be non-empty.")

    image_part = types.Part.from_bytes(data=image_bytes, mime_type=mime_type)
    return _generate_json_contents(
        [prompt, image_part],
        timeout_s=timeout_s,
        max_retries=max_retries,
        base_delay_s=base_delay_s,
        rate_limit_delay_s=rate_limit_delay_s,
        temperature=temperature,
        response_schema=response_schema,
        client=client,
        sleep_fn=sleep_fn,
    )


def generate_json_from_text(
    prompt: str,
    *,
    timeout_s: float = 15.0,
    max_retries: int = 2,
    base_delay_s: float = 1.0,
    rate_limit_delay_s: float = 3.0,
    temperature: float = 0.0,
    response_schema: Any = None,
    client: Any | None = None,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> dict[str, Any]:
    """Send a text prompt to Gemini in JSON mode (e.g., language detect + translate)."""
    if not prompt or not prompt.strip():
        raise ValueError("prompt must be non-empty.")

    return _generate_json_contents(
        prompt,
        timeout_s=timeout_s,
        max_retries=max_retries,
        base_delay_s=base_delay_s,
        rate_limit_delay_s=rate_limit_delay_s,
        temperature=temperature,
        response_schema=response_schema,
        client=client,
        sleep_fn=sleep_fn,
    )
