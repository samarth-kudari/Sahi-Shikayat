"""Deterministic unit tests for backend/llm.py, backend/classifier.py, and eval/run_folder.py."""

from __future__ import annotations

import io
import json
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
from google.genai import errors
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from backend.classifier import VALID_CATEGORIES, classify  # noqa: E402
from backend.llm import (  # noqa: E402
    LLMConfigError,
    LLMError,
    LLMRateLimitError,
    LLMResponseError,
    LLMTimeoutError,
    generate_json_from_image,
)
from eval.run_folder import evaluate_folder  # noqa: E402


def _make_image_bytes(fmt: str = "JPEG", size: tuple[int, int] = (16, 16)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, color=(120, 80, 40)).save(buf, format=fmt)
    return buf.getvalue()


class _FakeModels:
    def __init__(self, outcomes: list[object]):
        self.outcomes = list(outcomes)
        self.calls: list[dict] = []

    def generate_content(self, *, model: str, contents: list, config: object):
        self.calls.append({"model": model, "contents": contents, "config": config})
        if not self.outcomes:
            raise AssertionError("No fake outcomes remaining.")
        next_item = self.outcomes.pop(0)
        if isinstance(next_item, BaseException):
            raise next_item
        return SimpleNamespace(text=next_item)


class _FakeClient:
    def __init__(self, outcomes: list[object]):
        self.models = _FakeModels(outcomes)


def _api_error(code: int, status: str, message: str, headers: dict | None = None):
    fake_resp = SimpleNamespace(headers=headers or {})
    return errors.APIError(
        code,
        {"error": {"code": code, "status": status, "message": message}},
        response=fake_resp,
    )


def test_llm_requires_env_vars(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    monkeypatch.chdir(tmp_path)
    monkeypatch.delenv("LLM_API_KEY", raising=False)
    monkeypatch.delenv("LLM_MODEL", raising=False)

    with pytest.raises(LLMConfigError) as exc_info:
        generate_json_from_image(b"abc", "image/jpeg", "classify")
    assert "LLM_API_KEY" in str(exc_info.value)
    assert "LLM_MODEL" in str(exc_info.value)


def test_llm_happy_path_parses_json_and_fences(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("LLM_MODEL", "gemini-test-model")
    client = _FakeClient(['```json\n{"category": "pothole", "severity": 3}\n```'])

    result = generate_json_from_image(
        b"img-bytes",
        "image/jpeg",
        "Inspect this",
        client=client,
    )
    assert result == {"category": "pothole", "severity": 3}
    assert len(client.models.calls) == 1
    assert client.models.calls[0]["model"] == "gemini-test-model"
    assert client.models.calls[0]["config"].response_mime_type == "application/json"


def test_llm_retries_twice_on_timeout_then_raises(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("LLM_MODEL", "gemini-test-model")
    sleeps: list[float] = []
    client = _FakeClient(
        [TimeoutError("read timed out"), TimeoutError("read timed out"), TimeoutError("read timed out")]
    )

    with pytest.raises(LLMTimeoutError):
        generate_json_from_image(
            b"img-bytes",
            "image/jpeg",
            "Inspect this",
            max_retries=2,
            base_delay_s=1.0,
            client=client,
            sleep_fn=sleeps.append,
        )

    assert len(client.models.calls) == 3
    assert sleeps == [1.0, 2.0]


def test_llm_429_uses_retry_after_and_longer_backoff(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("LLM_MODEL", "gemini-test-model")
    sleeps: list[float] = []
    client = _FakeClient(
        [
            _api_error(429, "RESOURCE_EXHAUSTED", "quota hit", headers={"Retry-After": "4"}),
            _api_error(429, "RESOURCE_EXHAUSTED", "quota hit"),
            json.dumps({"ok": True}),
        ]
    )

    result = generate_json_from_image(
        b"img-bytes",
        "image/jpeg",
        "Inspect this",
        max_retries=2,
        base_delay_s=1.0,
        rate_limit_delay_s=3.0,
        client=client,
        sleep_fn=sleeps.append,
    )
    assert result == {"ok": True}
    assert len(client.models.calls) == 3
    assert sleeps == [4.0, 6.0]


def test_llm_429_exhausted_raises_rate_limit_error(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("LLM_MODEL", "gemini-test-model")
    sleeps: list[float] = []
    err = _api_error(429, "RESOURCE_EXHAUSTED", "rate limit")
    client = _FakeClient([err, err, err])

    with pytest.raises(LLMRateLimitError):
        generate_json_from_image(
            b"img-bytes",
            "image/jpeg",
            "Inspect this",
            max_retries=2,
            rate_limit_delay_s=2.0,
            client=client,
            sleep_fn=sleeps.append,
        )
    assert sleeps == [2.0, 4.0]


def test_llm_non_retryable_400_fails_without_retry(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("LLM_MODEL", "gemini-test-model")
    sleeps: list[float] = []
    client = _FakeClient([_api_error(400, "INVALID_ARGUMENT", "bad request")])

    with pytest.raises(LLMError):
        generate_json_from_image(
            b"img-bytes",
            "image/jpeg",
            "Inspect this",
            client=client,
            sleep_fn=sleeps.append,
        )
    assert len(client.models.calls) == 1
    assert sleeps == []


def test_llm_bad_json_retries_and_raises_response_error(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("LLM_MODEL", "gemini-test-model")
    sleeps: list[float] = []
    client = _FakeClient(["not-json", "[1, 2, 3]", ""])

    with pytest.raises(LLMResponseError):
        generate_json_from_image(
            b"img-bytes",
            "image/jpeg",
            "Inspect this",
            max_retries=2,
            base_delay_s=0.5,
            client=client,
            sleep_fn=sleeps.append,
        )
    assert len(client.models.calls) == 3
    assert sleeps == [0.5, 1.0]


def test_classify_enforces_danger_for_open_manhole_and_live_wire():
    img = _make_image_bytes("JPEG")
    for category in ("open_manhole", "live_wire"):
        res = classify(
            img,
            "dangerous street spot",
            llm_fn=lambda *_args, cat=category: {
                "category": cat,
                "severity": 5,
                "danger": False,  # Intentionally wrong from LLM to test deterministic guard.
                "confidence": 0.91,
                "reason": f"Visible {cat} hazard on public road.",
            },
        )
        assert res["category"] == category
        assert res["danger"] is True
        assert res["severity"] == 5
        assert res["needs_review"] is False


def test_classify_non_civic_unclear_clamps_severity_and_flags_review():
    img = _make_image_bytes("PNG")
    res = classify(
        img,
        "",
        llm_fn=lambda *_args: {
            "category": "unclear",
            "severity": 4,
            "danger": True,
            "confidence": 0.85,
            "reason": "This looks like an indoor selfie, not a civic issue.",
        },
    )
    assert res["category"] == "unclear"
    assert res["severity"] == 1
    assert res["danger"] is False
    assert res["needs_review"] is True


def test_classify_clamps_bounds_and_unknown_category():
    img = _make_image_bytes("JPEG")
    res = classify(
        img,
        "messy corner",
        llm_fn=lambda *_args: {
            "category": "alien_invasion",
            "severity": 99,
            "danger": "false",
            "confidence": 1.4,
            "reason": "Line one\nLine two",
        },
    )
    assert res["category"] in VALID_CATEGORIES
    assert res["category"] == "unclear"
    assert res["severity"] == 1
    assert res["confidence"] == 1.0
    assert "\n" not in res["reason"]
    assert res["needs_review"] is True


def test_classify_low_confidence_downgrades_or_flags_review():
    img = _make_image_bytes("JPEG")
    mid = classify(
        img,
        "dim light",
        llm_fn=lambda *_args: {
            "category": "streetlight",
            "severity": 2,
            "danger": False,
            "confidence": 0.48,
            "reason": "Streetlight looks unlit in low light.",
        },
    )
    assert mid["category"] == "streetlight"
    assert mid["needs_review"] is True

    too_low = classify(
        img,
        "blurry",
        llm_fn=lambda *_args: {
            "category": "pothole",
            "severity": 3,
            "danger": False,
            "confidence": 0.25,
            "reason": "Image is too blurry to verify road surface.",
        },
    )
    assert too_low["category"] == "unclear"
    assert too_low["needs_review"] is True


def test_classify_corrupt_image_and_llm_error_never_crash():
    called = False

    def _should_not_run(*_args):
        nonlocal called
        called = True
        return {}

    bad = classify(b"not an image", "broken road", llm_fn=_should_not_run)
    assert called is False
    assert bad["category"] == "unclear"
    assert bad["needs_review"] is True

    def _raise_429(*_args):
        raise LLMRateLimitError("429 quota exhausted")

    rate_limited = classify(_make_image_bytes("JPEG"), "road flooded", llm_fn=_raise_429)
    assert rate_limited["category"] == "unclear"
    assert rate_limited["danger"] is False
    assert rate_limited["needs_review"] is True
    assert "429" in rate_limited["reason"]


def test_classify_converts_bmp_to_png():
    seen_mimes: list[str] = []

    def _fake_llm(_data: bytes, mime: str, _prompt: str):
        seen_mimes.append(mime)
        return {
            "category": "garbage",
            "severity": 3,
            "danger": False,
            "confidence": 0.88,
            "reason": "Overflowing roadside garbage pile.",
        }

    res = classify(_make_image_bytes("BMP"), "garbage near gate", llm_fn=_fake_llm)
    assert seen_mimes == ["image/png"]
    assert res["category"] == "garbage"


def test_eval_folder_prints_table(tmp_path: Path):
    (tmp_path / "a_pothole.jpg").write_bytes(_make_image_bytes("JPEG"))
    (tmp_path / "a_pothole.txt").write_text("deep hole near bus stop", encoding="utf-8")
    (tmp_path / "b_selfie.png").write_bytes(_make_image_bytes("PNG"))

    def _fake_classifier(_img: bytes, note: str) -> dict:
        if "bus stop" in note:
            return {
                "category": "pothole",
                "severity": 4,
                "danger": False,
                "confidence": 0.92,
                "reason": "Deep pothole on asphalt lane.",
                "needs_review": False,
            }
        return {
            "category": "unclear",
            "severity": 1,
            "danger": False,
            "confidence": 0.80,
            "reason": "Not a civic issue.",
            "needs_review": True,
        }

    report, rows = evaluate_folder(tmp_path, classifier_fn=_fake_classifier)
    assert len(rows) == 2
    assert "a_pothole.jpg" in report
    assert "b_selfie.png" in report
    assert "pothole" in report
    assert "Processed 2 image(s)" in report
