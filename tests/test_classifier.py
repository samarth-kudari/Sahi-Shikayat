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

from backend.classifier import (  # noqa: E402
    VALID_CATEGORIES,
    apply_danger_override,
    classify,
    clear_classification_cache,
    get_classification_cache_size,
    prepare_note,
)
from backend import llm as llm_module  # noqa: E402
from backend.llm import (  # noqa: E402
    LLMConfigError,
    LLMError,
    LLMRateLimitError,
    LLMResponseError,
    LLMTimeoutError,
    generate_json_from_image,
    generate_json_from_text,
)
from eval.eval_labelled import evaluate_labelled_folder, load_labelled_rows  # noqa: E402
from eval.run_folder import evaluate_folder  # noqa: E402


@pytest.fixture(autouse=True)
def _reset_cache():
    """Keep SHA-256 cache isolated between tests."""
    clear_classification_cache()
    yield
    clear_classification_cache()


def _make_image_bytes(
    fmt: str = "JPEG",
    size: tuple[int, int] = (16, 16),
    color: tuple[int, int, int] = (120, 80, 40),
) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, color=color).save(buf, format=fmt)
    return buf.getvalue()


class _FakeModels:
    def __init__(self, outcomes: list[object]):
        self.outcomes = list(outcomes)
        self.calls: list[dict] = []

    def generate_content(self, *, model: str, contents: object, config: object):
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
    monkeypatch.setattr(llm_module, "_candidate_env_paths", lambda: [tmp_path / ".env"])
    monkeypatch.delenv("LLM_API_KEY", raising=False)
    monkeypatch.delenv("LLM_MODEL", raising=False)

    with pytest.raises(LLMConfigError) as exc_info:
        generate_json_from_image(b"abc", "image/jpeg", "classify")
    assert "LLM_API_KEY" in str(exc_info.value)
    assert "LLM_MODEL" in str(exc_info.value)


def test_llm_reads_backend_dotenv(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    env_file = tmp_path / "backend" / ".env"
    env_file.parent.mkdir(parents=True, exist_ok=True)
    env_file.write_text(
        "LLM_API_KEY=dummy-test-value\nLLM_MODEL=dummy-model-name\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(llm_module, "_candidate_env_paths", lambda: [env_file])
    monkeypatch.delenv("LLM_API_KEY", raising=False)
    monkeypatch.delenv("LLM_MODEL", raising=False)

    api_key, model = llm_module.load_llm_config()
    assert api_key == "dummy-test-value"
    assert model == "dummy-model-name"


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


def test_llm_text_mode_parses_json(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("LLM_MODEL", "gemini-test-model")
    client = _FakeClient([json.dumps({"language": "hi", "note_en": "Open manhole near gate"})])

    result = generate_json_from_text("Translate note", client=client)
    assert result == {"language": "hi", "note_en": "Open manhole near gate"}


def test_llm_retries_twice_on_timeout_with_clear_slow_api_message(
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setenv("LLM_MODEL", "gemini-test-model")
    sleeps: list[float] = []
    client = _FakeClient(
        [TimeoutError("read timed out"), TimeoutError("read timed out"), TimeoutError("read timed out")]
    )

    with pytest.raises(LLMTimeoutError) as exc_info:
        generate_json_from_image(
            b"img-bytes",
            "image/jpeg",
            "Inspect this",
            timeout_s=12.0,
            max_retries=2,
            base_delay_s=1.0,
            client=client,
            sleep_fn=sleeps.append,
        )

    assert "slowly" in str(exc_info.value).lower()
    assert "12.0s" in str(exc_info.value)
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


def test_llm_connection_error_retries_and_redacts_secret_query(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("LLM_MODEL", "gemini-test-model")
    sleeps: list[float] = []
    client = _FakeClient(
        [
            ConnectionError("socket reset for ?key=supersecret123"),
            json.dumps({"ok": True}),
        ]
    )
    assert (
        generate_json_from_image(
            b"img-bytes",
            "image/jpeg",
            "Inspect this",
            max_retries=2,
            base_delay_s=0.25,
            client=client,
            sleep_fn=sleeps.append,
        )
        == {"ok": True}
    )
    assert sleeps == [0.25]

    exhausted = _FakeClient([ConnectionError("failed ?key=topsecret"), ConnectionError("failed ?key=topsecret")])
    with pytest.raises(LLMError) as exc_info:
        generate_json_from_image(
            b"img-bytes",
            "image/jpeg",
            "Inspect this",
            max_retries=1,
            base_delay_s=0.1,
            client=exhausted,
            sleep_fn=lambda _d: None,
        )
    assert "topsecret" not in str(exc_info.value)
    assert "[REDACTED]" in str(exc_info.value)


def test_classify_enforces_danger_and_min_severity_4_for_danger_categories():
    img = _make_image_bytes("JPEG")
    for category in ("open_manhole", "live_wire"):
        res = classify(
            img,
            "dangerous street spot",
            use_cache=False,
            llm_fn=lambda *_args, cat=category: {
                "category": cat,
                "severity": 2,  # Deliberately under-scored to test deterministic override.
                "danger": False,
                "confidence": 0.91,
                "reason": f"Visible {cat} hazard on public road.",
            },
        )
        assert res["category"] == category
        assert res["danger"] is True
        assert res["severity"] >= 4
        assert res["needs_review"] is False


@pytest.mark.parametrize(
    "hazard_note",
    [
        "Missing manhole near school gate",
        "Open drain cover on main road",
        "Naked wire hanging near bus stop",
        "Water puddle has electric current and sparking",
        "सड़क पर खुला मैनहोल है और चिंगारी निकल रही है",
        "नंगा तार नीचे गिरा है करंट लग सकता है",
        "Yahan khula manhole hai aur bijli ka nanga taar latak raha hai",
        "Pole se chingari aur karant aa raha hai",
        "रस्त्यावर उघडे मॅनहोल आहे आणि विजेची तार तुटलेली आहे",
        "खांबावर ठिणगी पडत आहे",
        "Manhole khula hai aur taar tuta hai",
        "Drain cover missing and wire hanging over footpath",
        "मॅनहोल उघडे आहे आणि तार तुटली आहे",
    ],
)
def test_danger_override_multilingual_keywords(hazard_note: str):
    base = {
        "category": "pothole",
        "severity": 2,
        "danger": False,
        "confidence": 0.85,
        "reason": "Road hazard visible.",
        "needs_review": False,
    }
    overridden = apply_danger_override(base, note=hazard_note, note_en=hazard_note)
    assert overridden["danger"] is True
    assert overridden["severity"] >= 4
    assert "Danger override" in overridden["reason"]


def test_danger_override_avoids_false_positives():
    base = {
        "category": "pothole",
        "severity": 2,
        "danger": False,
        "confidence": 0.85,
        "reason": "Small road pothole.",
        "needs_review": False,
    }
    safe = apply_danger_override(
        base,
        note="Currently blocking lane, sparkling clean curb nearby",
        note_en="Currently blocking lane, sparkling clean curb nearby",
    )
    assert safe["danger"] is False
    assert safe["severity"] == 2


def test_note_handling_detects_and_translates_preserving_original():
    english = prepare_note("Large pothole near railway station")
    assert english["language"] == "en"
    assert english["note"] == "Large pothole near railway station"
    assert english["note_en"] == "Large pothole near railway station"
    assert english["translated"] is False

    hindi_raw = "यहाँ सड़क पर खुला मैनहोल है"
    hindi = prepare_note(
        hindi_raw,
        text_llm_fn=lambda _p: {
            "language": "hi",
            "note_en": "There is an open manhole on the road here",
        },
    )
    assert hindi["language"] == "hi"
    assert hindi["note"] == hindi_raw
    assert hindi["note_en"] == "There is an open manhole on the road here"
    assert hindi["translated"] is True
    assert hindi["needs_review"] is False


def test_note_translation_failure_keeps_original_and_flags_review():
    raw = "येथे उघडी गटार आहे"
    failed = prepare_note(
        raw,
        text_llm_fn=lambda _p: (_ for _ in ()).throw(LLMTimeoutError("slow API")),
    )
    assert failed["note"] == raw
    assert failed["note_en"] == raw
    assert failed["language"] == "unknown"
    assert failed["needs_review"] is True


def test_classify_confidence_below_0_6_flags_needs_review_with_reason():
    img = _make_image_bytes("JPEG")
    below = classify(
        img,
        "dim light",
        use_cache=False,
        llm_fn=lambda *_args: {
            "category": "streetlight",
            "severity": 2,
            "danger": False,
            "confidence": 0.59,
            "reason": "Streetlight looks unlit in low light.",
        },
    )
    assert below["category"] == "streetlight"
    assert below["needs_review"] is True
    assert "0.60" in below["reason"]

    at_threshold = classify(
        img,
        "dim light",
        use_cache=False,
        llm_fn=lambda *_args: {
            "category": "streetlight",
            "severity": 2,
            "danger": False,
            "confidence": 0.60,
            "reason": "Broken streetlight pole near crossing.",
        },
    )
    assert at_threshold["category"] == "streetlight"
    assert at_threshold["needs_review"] is False


def test_classify_non_civic_unclear_and_bounds():
    img = _make_image_bytes("PNG")
    unclear = classify(
        img,
        "",
        use_cache=False,
        llm_fn=lambda *_args: {
            "category": "unclear",
            "severity": 4,
            "danger": True,
            "confidence": 0.85,
            "reason": "This looks like an indoor selfie, not a civic issue.",
        },
    )
    assert unclear["category"] == "unclear"
    assert unclear["severity"] == 1
    assert unclear["danger"] is False
    assert unclear["needs_review"] is True

    clamped = classify(
        img,
        "messy corner",
        use_cache=False,
        llm_fn=lambda *_args: {
            "category": "alien_invasion",
            "severity": 99,
            "danger": "false",
            "confidence": 1.4,
            "reason": "Line one\nLine two",
        },
    )
    assert clamped["category"] in VALID_CATEGORIES
    assert clamped["category"] == "unclear"
    assert clamped["severity"] == 1
    assert clamped["confidence"] == 1.0
    assert "\n" not in clamped["reason"]
    assert clamped["needs_review"] is True


def test_classify_sha256_cache_hits_and_never_caches_failures():
    img = _make_image_bytes("JPEG", color=(10, 20, 30))
    calls = 0

    def _failing_then_ok(_data: bytes, _mime: str, _prompt: str):
        nonlocal calls
        calls += 1
        if calls == 1:
            raise LLMRateLimitError("429 quota exhausted")
        return {
            "category": "garbage",
            "severity": 3,
            "danger": False,
            "confidence": 0.88,
            "reason": "Overflowing roadside garbage pile.",
        }

    # First call fails: must NOT invent results and must NOT cache the failure.
    err_res = classify(img, "roadside trash", llm_fn=_failing_then_ok)
    assert err_res["category"] == "unclear"
    assert err_res["needs_review"] is True
    assert err_res["cached"] is False
    assert "429" in err_res["reason"]
    assert get_classification_cache_size() == 0

    # Second call succeeds and populates SHA-256 cache.
    ok_res = classify(img, "roadside trash", llm_fn=_failing_then_ok)
    assert ok_res["category"] == "garbage"
    assert ok_res["cached"] is False
    assert calls == 2
    assert get_classification_cache_size() == 1

    # Third call on identical image hits SHA-256 cache without calling LLM,
    # while still running deterministic danger override for the current note.
    cached_res = classify(img, "naked wire sparking here", llm_fn=_failing_then_ok)
    assert calls == 2
    assert cached_res["cached"] is True
    assert cached_res["danger"] is True
    assert cached_res["severity"] >= 4


def test_classify_corrupt_image_and_bmp_conversion():
    called = False

    def _should_not_run(*_args):
        nonlocal called
        called = True
        return {}

    bad = classify(b"not an image", "broken road", llm_fn=_should_not_run)
    assert called is False
    assert bad["category"] == "unclear"
    assert bad["needs_review"] is True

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


def test_eval_labelled_markdown_metrics_and_danger_recall(tmp_path: Path):
    # Create 4 labelled images across pothole, open_manhole, live_wire, and garbage.
    (tmp_path / "p1.jpg").write_bytes(_make_image_bytes("JPEG", color=(1, 2, 3)))
    (tmp_path / "m1.jpg").write_bytes(_make_image_bytes("JPEG", color=(4, 5, 6)))
    (tmp_path / "w1.jpg").write_bytes(_make_image_bytes("JPEG", color=(7, 8, 9)))
    (tmp_path / "g1.jpg").write_bytes(_make_image_bytes("JPEG", color=(10, 11, 12)))

    # UTF-8 BOM CSV with minimal required columns + optional note.
    (tmp_path / "labels.csv").write_text(
        "\ufefffilename,category,note\n"
        "p1.jpg,pothole,deep pothole\n"
        "m1.jpg,open_manhole,uncovered drain\n"
        "w1.jpg,live_wire,sparking cable\n"
        "g1.jpg,garbage,trash pile\n",
        encoding="utf-8",
    )

    # Mock predictions:
    # - p1: pothole (TP)
    # - m1: misclassified as pothole with danger=False (missed danger!)
    # - w1: live_wire with danger=True (TP)
    # - g1: garbage (TP)
    preds_by_note = {
        "deep pothole": {"category": "pothole", "danger": False, "confidence": 0.9, "needs_review": False},
        "uncovered drain": {"category": "pothole", "danger": False, "confidence": 0.7, "needs_review": False},
        "sparking cable": {"category": "live_wire", "danger": True, "confidence": 0.95, "needs_review": False},
        "trash pile": {"category": "garbage", "danger": False, "confidence": 0.85, "needs_review": False},
    }

    markdown, metrics, records = evaluate_labelled_folder(
        tmp_path,
        classifier_fn=lambda _img, note: preds_by_note[note],
    )
    assert len(records) == 4
    assert metrics["correct"] == 3
    assert metrics["accuracy"] == pytest.approx(0.75)
    # Danger recall: 1 of 2 true danger samples flagged danger=True (50.0%).
    assert metrics["danger_actual"] == 2
    assert metrics["danger_flagged_tp"] == 1
    assert metrics["danger_recall"] == pytest.approx(0.5)
    # Pothole precision = 1/2 (50.0%), recall = 1/1 (100.0%).
    pothole_row = next(r for r in metrics["per_category"] if r["category"] == "pothole")
    assert pothole_row["precision"] == pytest.approx(0.5)
    assert pothole_row["recall"] == pytest.approx(1.0)

    assert "| Category | Precision | Recall | Support |" in markdown
    assert "**Overall Accuracy:** 75.0% (3/4)" in markdown
    assert "**Danger-Class Recall:** 50.0% (1/2)" in markdown
    assert "`open_manhole` -> `pothole` (1x; e.g. `m1.jpg`)" in markdown


def test_eval_labelled_validates_csv_errors(tmp_path: Path):
    (tmp_path / "x.jpg").write_bytes(_make_image_bytes("JPEG"))
    (tmp_path / "labels.csv").write_text("filename,category\nx.jpg,not_a_real_cat\n", encoding="utf-8")

    with pytest.raises(ValueError, match="Invalid category"):
        load_labelled_rows(tmp_path, tmp_path / "labels.csv")

    (tmp_path / "labels.csv").write_text("filename,category\nmissing.jpg,pothole\n", encoding="utf-8")
    with pytest.raises(FileNotFoundError, match="missing.jpg"):
        load_labelled_rows(tmp_path, tmp_path / "labels.csv")
