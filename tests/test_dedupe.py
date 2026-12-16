"""Deterministic pytest suite for P3 deduplication (backend/dedupe.py)."""

from __future__ import annotations

import json
import math
import sys
import types
from pathlib import Path

import pytest

from backend import dedupe
from backend.photo_check import check_photo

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

    import backend

    fake_llm = types.ModuleType("backend.llm")
    fake_llm.judge_same_issue = fake_judge
    monkeypatch.setitem(sys.modules, "backend.llm", fake_llm)
    monkeypatch.setattr(backend, "llm", fake_llm, raising=False)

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


# --- End-to-end hackathon problem scenarios using seed/ demo assets ---

def test_scenario_1_25_underpass_reports_within_40m_merge_into_one_ticket(monkeypatch):
    manifest = json.loads(Path("seed/demo_scenarios.json").read_text(encoding="utf-8"))
    scenario = next(s for s in manifest["scenarios"] if s["id"] == "underpass_cluster")
    center_lat = scenario["center"]["lat"]
    center_lng = scenario["center"]["lng"]
    photo_1 = Path(scenario["photo_files"][0]).read_bytes()
    photo_2 = Path(scenario["photo_files"][1]).read_bytes()

    # Alternate strong semantic matches (0.89) and borderline paraphrases (0.68) resolved by vision judge.
    def deterministic_sim(query: str, candidates: list[str]) -> list[float]:
        score = 0.68 if "bridge" in query.lower() else 0.89
        return [score for _ in candidates]

    monkeypatch.setattr(dedupe, "_compute_text_similarities", deterministic_sim)

    def underpass_judge(_img_a: bytes, _img_b: bytes, _prompt: str) -> dict:
        return {"same_issue": True, "reason": "Both photos show the same flooded underpass."}

    open_tickets: list[dict] = []
    notes = scenario["sample_notes"]

    for idx in range(25):
        # First report at the center; remaining 24 spread around a <= 38 m circle from it.
        if idx == 0:
            d_lat = 0.0
            d_lng = 0.0
        else:
            angle = (2.0 * math.pi * idx) / 24.0
            radius_deg = 0.00015 + (idx % 3) * 0.00009  # ~16 m to ~36 m
            d_lat = radius_deg * math.sin(angle)
            d_lng = radius_deg * math.cos(angle)
        img_bytes = photo_1 if idx % 2 == 0 else photo_2
        note_en = notes[idx % len(notes)]

        report = {
            "lat": center_lat + d_lat,
            "lng": center_lng + d_lng,
            "category": "waterlogging",
            "danger": False,
            "note_en": note_en,
            "photo_hash": f"underpass-hash-{idx % 2}",
            "image_bytes": img_bytes,
        }
        res = dedupe.find_duplicate(report, open_tickets, judge_fn=underpass_judge)
        if res["decision"] == "new":
            open_tickets.append(
                {
                    "id": len(open_tickets) + 1,
                    "lat": report["lat"],
                    "lng": report["lng"],
                    "category": report["category"],
                    "danger": report["danger"],
                    "title": f"Waterlogging: {note_en}",
                    "ai_reason": "Flooded underpass",
                    "status": "open",
                    "image_bytes": img_bytes,
                    "photo_hash": report["photo_hash"],
                    "report_count": 1,
                }
            )
        else:
            assert res["decision"] == "merge"
            assert res["distance_m"] <= 40.0
            matched = next(t for t in open_tickets if t["id"] == res["ticket_id"])
            matched["report_count"] += 1

    assert len(open_tickets) == 1
    assert open_tickets[0]["report_count"] == 25


def test_scenario_2_pothole_and_garbage_15m_apart_stay_separate(monkeypatch):
    monkeypatch.setattr(dedupe, "_compute_text_similarities", lambda q, c: [0.95 for _ in c])
    manifest = json.loads(Path("seed/demo_scenarios.json").read_text(encoding="utf-8"))
    scenario = next(s for s in manifest["scenarios"] if s["id"] == "same_street_different_issues")
    pothole_rep, garbage_rep = scenario["reports"]

    dist = dedupe._haversine_m(
        pothole_rep["lat"], pothole_rep["lng"], garbage_rep["lat"], garbage_rep["lng"]
    )
    assert 12.0 <= dist <= 18.0

    open_tickets = [
        {
            "id": 1,
            "lat": pothole_rep["lat"],
            "lng": pothole_rep["lng"],
            "category": pothole_rep["category"],
            "danger": False,
            "title": f"Pothole: {pothole_rep['note_en']}",
            "status": "open",
        }
    ]
    res = dedupe.find_duplicate(garbage_rep, open_tickets)
    assert res["decision"] == "new"
    assert res["ticket_id"] is None


def test_scenario_3_open_manhole_300m_away_stays_separate(monkeypatch):
    monkeypatch.setattr(dedupe, "_compute_text_similarities", lambda q, c: [0.99 for _ in c])
    manifest = json.loads(Path("seed/demo_scenarios.json").read_text(encoding="utf-8"))
    underpass = next(s for s in manifest["scenarios"] if s["id"] == "underpass_cluster")
    manhole = next(s for s in manifest["scenarios"] if s["id"] == "open_manhole_300m")

    dist = dedupe._haversine_m(
        underpass["center"]["lat"], underpass["center"]["lng"], manhole["lat"], manhole["lng"]
    )
    assert 290.0 <= dist <= 310.0

    # Even with an earlier underpass ticket and another manhole 300 m away, it stays separate.
    open_tickets = [
        {
            "id": 1,
            "lat": underpass["center"]["lat"],
            "lng": underpass["center"]["lng"],
            "category": "waterlogging",
            "danger": False,
            "title": "Waterlogging: Flooded underpass",
            "status": "open",
        },
        {
            "id": 2,
            "lat": underpass["center"]["lat"],
            "lng": underpass["center"]["lng"],
            "category": "open_manhole",
            "danger": True,
            "title": "Open Manhole: Uncovered pit",
            "status": "open",
        },
    ]
    res = dedupe.find_duplicate(manhole, open_tickets)
    assert res["decision"] == "new"
    assert res["ticket_id"] is None


def test_scenario_4_same_photo_from_different_locations_gets_photo_reused():
    manifest = json.loads(Path("seed/demo_scenarios.json").read_text(encoding="utf-8"))
    scenario = next(s for s in manifest["scenarios"] if s["id"] == "reused_photo_different_location")
    img_bytes = Path(scenario["photo_file"]).read_bytes()

    first = check_photo(
        img_bytes,
        scenario["first_location"]["lat"],
        scenario["first_location"]["lng"],
        known_hashes=[],
    )
    assert first["phash"]

    second = check_photo(
        img_bytes,
        scenario["second_location"]["lat"],
        scenario["second_location"]["lng"],
        known_hashes=[first["phash"]],
    )
    codes = [f["code"] for f in second["flags"]]
    assert "PHOTO_REUSED" in codes


def test_scenario_5_no_exif_is_soft_flag_not_rejection():
    manifest = json.loads(Path("seed/demo_scenarios.json").read_text(encoding="utf-8"))
    scenario = next(s for s in manifest["scenarios"] if s["id"] == "no_exif_soft_signal")
    img_bytes = Path(scenario["photo_file"]).read_bytes()

    res = check_photo(img_bytes, scenario["lat"], scenario["lng"], known_hashes=[])
    assert [f["code"] for f in res["flags"]] == ["NO_EXIF"]
    assert res["score"] > 0
    assert len(res["phash"]) == 16


def test_demo_manifest_seed_files_exist_and_under_300kb():
    manifest = json.loads(Path("seed/demo_scenarios.json").read_text(encoding="utf-8"))
    referenced: set[Path] = set()
    for scenario in manifest["scenarios"]:
        if "photo_file" in scenario:
            referenced.add(Path(scenario["photo_file"]))
        for p in scenario.get("photo_files", []):
            referenced.add(Path(p))
        for rep in scenario.get("reports", []):
            if "photo_file" in rep:
                referenced.add(Path(rep["photo_file"]))

    assert len(referenced) >= 5
    for path in sorted(referenced):
        assert path.is_file(), f"Missing seed file: {path}"
        assert path.stat().st_size < 300 * 1024


def test_tuning_sweep_metrics_and_markdown_table():
    from tuning.tune_thresholds import (
        attach_similarities,
        evaluate_threshold,
        format_markdown_table,
        load_labeled_pairs,
        run_sweep,
    )

    pairs = load_labeled_pairs()
    assert len(pairs) >= 10

    enriched = attach_similarities(
        pairs,
        similarity_fn=lambda a, b: 0.88 if "underpass" in a.lower() or "pothole" in a.lower() else 0.75,
    )
    row = evaluate_threshold(enriched, max_distance_m=50.0, min_similarity=0.78)
    assert 0.0 <= row["precision"] <= 1.0
    assert 0.0 <= row["recall"] <= 1.0
    assert 0.0 <= row["false_merge_rate"] <= 1.0

    table = format_markdown_table(run_sweep(enriched, distances=(30.0, 50.0), similarities=(0.72, 0.78)))
    assert "| Distance (m) | Similarity |" in table
    assert "False-Merge Rate" in table


def test_get_llm_config_validates_missing_env_vars(monkeypatch):
    monkeypatch.setattr(dedupe, "load_dotenv", lambda *_args, **_kwargs: False)
    monkeypatch.delenv("LLM_API_KEY", raising=False)
    monkeypatch.delenv("LLM_MODEL", raising=False)

    with pytest.raises(RuntimeError, match="LLM_API_KEY"):
        dedupe._get_llm_config()

    monkeypatch.setenv("LLM_API_KEY", "dummy-test-key")
    with pytest.raises(RuntimeError, match="LLM_MODEL"):
        dedupe._get_llm_config()

    monkeypatch.setenv("LLM_MODEL", "gemini-2.5-flash")
    api_key, model_name, _, _ = dedupe._get_llm_config()
    assert api_key == "dummy-test-key"
    assert model_name == "gemini-2.5-flash"


def test_seed_scenario_manifest_compatible_with_p1_loader():
    raw = json.loads(Path("seed/scenario.json").read_text(encoding="utf-8"))
    reports = raw["reports"]
    assert len(reports) == 27
    for idx, entry in enumerate(reports):
        assert isinstance(entry["lat"], float), f"entry {idx} lat"
        assert isinstance(entry["lng"], float), f"entry {idx} lng"
        assert entry.get("note_en")
        photo_path = Path("seed") / entry["photo"]
        assert photo_path.is_file()
        assert photo_path.stat().st_size < 300 * 1024
