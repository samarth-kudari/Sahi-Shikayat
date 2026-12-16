"""Deterministic pytest suite for P3 deduplication (backend/dedupe.py)."""

from __future__ import annotations

import json
import sys
import types

import pytest

from backend import dedupe

BASE_LAT = 12.9716
BASE_LNG = 77.5946


@pytest.fixture(autouse=True)
def reset_judge_cache():
    dedupe.clear_judge_cache()
    yield
    dedupe.clear_judge_cache()


def _sample_ticket(**overrides) -> dict:
    base = {
        "id": 10,
        "lat": BASE_LAT + 0.00015,  # ~16.7 m north
        "lng": BASE_LNG,
        "category": "pothole",
        "danger": False,
        "title": "Pothole: Deep pothole near bus stop",
        "ai_reason": "Asphalt crater blocking left lane",
        "status": "open",
        "primary_photo_url": "",
        "image_bytes": b"ticket-photo-bytes",
        "photo_hash": "aaaa1111bbbb2222",
    }
    base.update(overrides)
    return base


def _sample_report(**overrides) -> dict:
    base = {
        "lat": BASE_LAT,
        "lng": BASE_LNG,
        "category": "pothole",
        "danger": False,
        "note_en": "Deep pothole right by the bus stop",
        "photo_hash": "cccc3333dddd4444",
        "image_bytes": b"new-photo-bytes",
    }
    base.update(overrides)
    return base


def test_haversine_radius_50m_and_20m_for_danger(monkeypatch):
    # Force high similarity so only distance decides eligibility.
    monkeypatch.setattr(dedupe, "_compute_text_similarities", lambda q, c: [0.91 for _ in c])

    # 60 m away (> 50 m) for pothole -> must be new.
    far_pothole = _sample_ticket(lat=BASE_LAT + 0.00055)
    res_far = dedupe.find_duplicate(_sample_report(), [far_pothole])
    assert res_far["decision"] == "new"
    assert res_far["ticket_id"] is None

    # 30 m away (> 20 m danger radius) for open_manhole -> must NOT merge.
    manhole_30m = _sample_ticket(
        id=22,
        lat=BASE_LAT + 0.00027,
        category="open_manhole",
        danger=True,
        title="Open Manhole: Uncovered pit",
    )
    res_danger_30m = dedupe.find_duplicate(
        _sample_report(category="open_manhole", danger=True),
        [manhole_30m],
    )
    assert res_danger_30m["decision"] == "new"

    # 15 m away (<= 20 m danger radius) for open_manhole -> merges.
    manhole_15m = _sample_ticket(
        id=23,
        lat=BASE_LAT + 0.00013,
        category="open_manhole",
        danger=True,
        title="Open Manhole: Uncovered pit",
    )
    res_danger_15m = dedupe.find_duplicate(
        _sample_report(category="open_manhole", danger=True),
        [manhole_15m],
    )
    assert res_danger_15m["decision"] == "merge"
    assert res_danger_15m["ticket_id"] == 23
    assert res_danger_15m["distance_m"] < 20.0


def test_requires_same_category_even_if_same_location(monkeypatch):
    monkeypatch.setattr(dedupe, "_compute_text_similarities", lambda q, c: [0.95 for _ in c])

    garbage_ticket = _sample_ticket(id=5, lat=BASE_LAT, lng=BASE_LNG, category="garbage")
    res = dedupe.find_duplicate(_sample_report(category="pothole"), [garbage_ticket])

    assert res["decision"] == "new"
    assert res["ticket_id"] is None


def test_high_similarity_merges_with_plain_english_reason(monkeypatch):
    monkeypatch.setattr(dedupe, "_compute_text_similarities", lambda q, c: [0.91 for _ in c])

    judge_calls = 0

    def fail_if_called(*_args):
        nonlocal judge_calls
        judge_calls += 1
        return {"same_issue": False, "reason": "Should not be called"}

    res = dedupe.find_duplicate(_sample_report(), [_sample_ticket()], judge_fn=fail_if_called)

    assert res["decision"] == "merge"
    assert res["ticket_id"] == 10
    assert res["similarity"] == 0.91
    assert 15.0 <= res["distance_m"] <= 20.0
    assert "merged:" in res["reasons"][0]
    assert "same category (pothole)" in res["reasons"][0]
    assert "0.91" in res["reasons"][0]
    assert judge_calls == 0


def test_low_similarity_creates_new_without_calling_judge(monkeypatch):
    monkeypatch.setattr(dedupe, "_compute_text_similarities", lambda q, c: [0.32 for _ in c])

    judge_calls = 0

    def fail_if_called(*_args):
        nonlocal judge_calls
        judge_calls += 1
        return {"same_issue": True, "reason": "Should not be called"}

    res = dedupe.find_duplicate(_sample_report(), [_sample_ticket()], judge_fn=fail_if_called)

    assert res["decision"] == "new"
    assert res["ticket_id"] is None
    assert res["similarity"] == 0.32
    assert judge_calls == 0


def test_borderline_calls_vision_judge_and_caches_result(monkeypatch):
    monkeypatch.setattr(dedupe, "_compute_text_similarities", lambda q, c: [0.66 for _ in c])

    calls = 0

    def fake_judge(img_a: bytes, img_b: bytes, prompt: str) -> str:
        nonlocal calls
        calls += 1
        assert img_a == b"new-photo-bytes"
        assert img_b == b"ticket-photo-bytes"
        assert "JSON" in prompt
        return json.dumps(
            {"same_issue": True, "reason": "Both images show the same water-filled crater."}
        )

    fake_llm = types.ModuleType("backend.llm")
    fake_llm.judge_same_issue = fake_judge
    monkeypatch.setitem(sys.modules, "backend.llm", fake_llm)

    first = dedupe.find_duplicate(_sample_report(), [_sample_ticket()])
    second = dedupe.find_duplicate(_sample_report(), [_sample_ticket()])

    assert first["decision"] == "merge"
    assert first["ticket_id"] == 10
    assert "vision judge confirmed" in first["reasons"][0]
    assert second["decision"] == "merge"
    assert "(cached judge)" in second["reasons"][0]
    assert calls == 1


def test_borderline_vision_judge_negative_returns_new(monkeypatch):
    monkeypatch.setattr(dedupe, "_compute_text_similarities", lambda q, c: [0.64 for _ in c])

    def negative_judge(*_args):
        return {"same_issue": False, "reason": "One photo is on the median and the other is by the curb."}

    res = dedupe.find_duplicate(_sample_report(), [_sample_ticket()], judge_fn=negative_judge)

    assert res["decision"] == "new"
    assert res["ticket_id"] is None
    assert "different issue" in res["reasons"][0]


def test_borderline_judge_failure_routes_to_review(monkeypatch):
    monkeypatch.setattr(dedupe, "_compute_text_similarities", lambda q, c: [0.65 for _ in c])

    def failing_judge(*_args):
        raise TimeoutError("Gemini API timed out")

    res = dedupe.find_duplicate(_sample_report(), [_sample_ticket()], judge_fn=failing_judge)

    assert res["decision"] == "review"
    assert res["ticket_id"] == 10
    assert "TimeoutError" in res["reasons"][0]


def test_clean_ticket_text_strips_category_prefix():
    ticket = {
        "category": "open_manhole",
        "title": "Open Manhole: Uncovered drain near school gate",
        "ai_reason": "Open manhole on pedestrian path",
    }
    cleaned = dedupe._clean_ticket_text(ticket)
    assert cleaned.startswith("Uncovered drain near school gate")
    assert not cleaned.startswith("Open Manhole:")
