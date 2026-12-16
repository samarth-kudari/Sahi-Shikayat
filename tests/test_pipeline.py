"""Deterministic unit and endpoint tests for the P1 backend pipeline."""

import json
import struct
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine

from backend import main as main_module
from backend import pipeline as pipeline_module
from backend import seed as seed_module
from backend.models import Ticket, get_session, is_ticket_sla_breached
from backend.pipeline import compute_priority_score, compute_sla_due, compute_sla_hours, extract_exif_metadata


def _build_minimal_jpeg_with_exif() -> bytes:
    """Build a valid minimal JPEG with TIFF APP1 EXIF (Software, DateTimeOriginal, GPS)."""
    # Little-endian TIFF header: "II", 42, offset to IFD0 = 8
    tiff_chunks = bytearray(b"II\x2a\x00\x08\x00\x00\x00")
    # IFD0: 3 entries (Software=0x0131, ExifIFDPointer=0x8769, GPSInfoIFDPointer=0x8825)
    # Size of IFD0 = 2 + 3*12 + 4 = 42 bytes -> starts at 8, ends at 50
    software_bytes = b"TestCam 1.0\x00"
    dt_bytes = b"2026:12:16 11:15:00\x00"

    software_off = 50
    exif_ifd_off = software_off + len(software_bytes)  # 62
    # ExifIFD has 1 entry (DateTimeOriginal=0x9003): 2 + 12 + 4 = 18 bytes -> ends at 80
    dt_off = exif_ifd_off + 18  # 80
    gps_ifd_off = dt_off + len(dt_bytes)  # 100
    # GPS IFD has 4 entries (LatRef=1, Lat=2, LngRef=3, Lng=4): 2 + 4*12 + 4 = 54 bytes -> ends at 154
    lat_data_off = gps_ifd_off + 54  # 154 (3 rationals = 24 bytes)
    lng_data_off = lat_data_off + 24  # 178 (3 rationals = 24 bytes)

    def entry(tag: int, typ: int, count: int, val_or_off: int) -> bytes:
        return struct.pack("<HHII", tag, typ, count, val_or_off)

    def ascii_inline(text4: bytes) -> int:
        return struct.unpack("<I", text4.ljust(4, b"\x00"))[0]

    ifd0 = bytearray(struct.pack("<H", 3))
    ifd0 += entry(0x0131, 2, len(software_bytes), software_off)
    ifd0 += entry(0x8769, 4, 1, exif_ifd_off)
    ifd0 += entry(0x8825, 4, 1, gps_ifd_off)
    ifd0 += struct.pack("<I", 0)

    exif_ifd = bytearray(struct.pack("<H", 1))
    exif_ifd += entry(0x9003, 2, len(dt_bytes), dt_off)
    exif_ifd += struct.pack("<I", 0)

    gps_ifd = bytearray(struct.pack("<H", 4))
    gps_ifd += entry(0x0001, 2, 2, ascii_inline(b"N\x00"))
    gps_ifd += entry(0x0002, 5, 3, lat_data_off)
    gps_ifd += entry(0x0003, 2, 2, ascii_inline(b"E\x00"))
    gps_ifd += entry(0x0004, 5, 3, lng_data_off)
    gps_ifd += struct.pack("<I", 0)

    # 12 deg 58 min 17.76 sec N = 12.9716; 77 deg 35 min 40.56 sec E = 77.5946
    lat_dms = struct.pack("<IIIIII", 12, 1, 58, 1, 1776, 100)
    lng_dms = struct.pack("<IIIIII", 77, 1, 35, 1, 4056, 100)

    tiff_chunks += ifd0 + software_bytes + exif_ifd + dt_bytes + gps_ifd + lat_dms + lng_dms
    app1_payload = b"Exif\x00\x00" + bytes(tiff_chunks)
    app1 = b"\xff\xe1" + struct.pack(">H", len(app1_payload) + 2) + app1_payload
    return b"\xff\xd8" + app1 + b"\xff\xd9"


@pytest.fixture()
def client(tmp_path, monkeypatch):
    """Provide a FastAPI TestClient backed by an isolated in-memory SQLite DB."""
    test_engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    SQLModel.metadata.create_all(test_engine)

    uploads_dir = tmp_path / "uploads"
    uploads_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(main_module, "UPLOADS_DIR", uploads_dir)

    def override_session():
        with Session(test_engine) as session:
            yield session

    main_module.app.dependency_overrides[get_session] = override_session
    with TestClient(main_module.app) as test_client:
        yield test_client
    main_module.app.dependency_overrides.clear()


def test_sla_tiers_and_sla_due():
    assert compute_sla_hours(severity=1, danger=True) == 4
    assert compute_sla_hours(severity=5, danger=True) == 4
    assert compute_sla_hours(severity=5, danger=False) == 24
    assert compute_sla_hours(severity=4, danger=False) == 24
    assert compute_sla_hours(severity=3, danger=False) == 72
    assert compute_sla_hours(severity=2, danger=False) == 72
    assert compute_sla_hours(severity=1, danger=False) == 168

    from datetime import datetime, timezone

    now = datetime(2026, 12, 16, 6, 0, 0, tzinfo=timezone.utc)
    hours, due = compute_sla_due(now, severity=2, danger=True)
    assert hours == 4
    assert (due - now).total_seconds() == 4 * 3600


def test_priority_formula_and_report_cap():
    # danger=True (1000) + severity=4 (400) + min(60, 50)*2 (100) + 10*0.5 (5) = 1505.0
    assert compute_priority_score(danger=True, severity=4, report_count=60, age_hours=10.0) == 1505.0
    danger_low = compute_priority_score(danger=True, severity=1, report_count=1, age_hours=0.0)
    non_danger_high = compute_priority_score(danger=False, severity=5, report_count=50, age_hours=0.0)
    assert danger_low > non_danger_high


def test_extract_exif_metadata_with_exifread():
    empty_exif = extract_exif_metadata(b"")
    assert empty_exif["has_exif"] is False
    assert empty_exif["gps_lat"] is None

    no_exif = extract_exif_metadata(b"\xff\xd8\xff\xd9")
    assert no_exif["has_exif"] is False

    jpeg_bytes = _build_minimal_jpeg_with_exif()
    parsed = extract_exif_metadata(jpeg_bytes)
    assert parsed["has_exif"] is True
    assert parsed["software"] == "TestCam 1.0"
    assert parsed["datetime"] == "2026:12:16 11:15:00"
    assert parsed["gps_lat"] == pytest.approx(12.9716, abs=1e-4)
    assert parsed["gps_lng"] == pytest.approx(77.5946, abs=1e-4)


def test_post_report_new_with_stubs_and_exif(client, monkeypatch):
    monkeypatch.setattr(
        pipeline_module,
        "check_photo",
        lambda _b, _lat, _lng, _h: {
            "flags": [],
            "score": 100,
            "exif": {"_placeholder": "stubbed"},
            "phash": "abcd1234",
            "is_placeholder": True,
        },
    )
    monkeypatch.setattr(
        pipeline_module,
        "classify",
        lambda _b, _n: {
            "category": "waterlogging",
            "severity": 3,
            "danger": False,
            "confidence": 0.9,
            "reason": "Stubbed classification",
            "is_placeholder": True,
        },
    )
    monkeypatch.setattr(
        pipeline_module,
        "find_duplicate",
        lambda _new, _open: {
            "decision": "new",
            "ticket_id": None,
            "distance_m": None,
            "similarity": 0.0,
            "reasons": ["No nearby duplicate"],
            "is_placeholder": True,
        },
    )

    jpeg_bytes = _build_minimal_jpeg_with_exif()
    resp = client.post(
        "/reports",
        data={
            "lat": "12.9716",
            "lng": "77.5946",
            "note": "Paani bhar gaya hai",
            "note_en": "Waterlogging near metro",
            "language": "hi",
            "ward": "Ward 110",
        },
        files={"photo": ("road.jpg", jpeg_bytes, "image/jpeg")},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["classification"]["is_placeholder"] is True
    assert body["dedupe"]["is_placeholder"] is True
    assert body["photo_check"]["is_placeholder"] is True

    # EXIF extracted directly via exifread and returned in plain English + structured dict.
    assert body["exif"]["has_exif"] is True
    assert body["exif"]["software"] == "TestCam 1.0"
    assert isinstance(body["decision_reasons"], list)
    assert any("Photo EXIF extracted" in r for r in body["decision_reasons"])
    assert any("Created new open ticket" in r for r in body["decision_reasons"])

    ticket = body["ticket"]
    assert ticket["priority_score"] == ticket["priority"]
    assert ticket["sla_due"] == ticket["sla_deadline"]
    assert ticket["primary_photo_url"].startswith("/uploads/")

    detail = client.get(f"/tickets/{ticket['id']}").json()
    assert len(detail["reports"]) == 1
    assert detail["reports"][0]["exif"]["software"] == "TestCam 1.0"


def test_real_seed_scenario_integration_with_p3_dedupe_and_photo_check(client, monkeypatch):
    """Verify real P3 check_photo + find_duplicate collapses seed/scenario.json into 3 tickets."""
    from pathlib import Path
    from backend import dedupe as dedupe_module

    if not Path("seed/scenario.json").is_file():
        pytest.skip("seed/scenario.json only present after P3 merge")

    def deterministic_classify(_bytes, note_en):
        low = note_en.lower()
        if "manhole" in low:
            return {
                "category": "open_manhole",
                "severity": 5,
                "danger": True,
                "confidence": 0.95,
                "reason": "Open manhole on roadway",
            }
        if "pothole" in low:
            return {
                "category": "pothole",
                "severity": 3,
                "danger": False,
                "confidence": 0.9,
                "reason": "Asphalt pothole",
            }
        return {
            "category": "waterlogging",
            "severity": 4,
            "danger": False,
            "confidence": 0.92,
            "reason": "Flooded underpass",
        }

    # Resolve /uploads/... against the test's temp UPLOADS_DIR and stub vision judge deterministically.
    def test_resolve_photo_bytes(record, url_keys):
        for key in ("image_bytes", "photo_bytes"):
            raw = record.get(key)
            if isinstance(raw, (bytes, bytearray)) and len(raw) > 0:
                return bytes(raw)
        for url_key in url_keys:
            url = str(record.get(url_key) or "").strip()
            if url.startswith("/uploads/"):
                cand = main_module.UPLOADS_DIR / Path(url).name
                if cand.is_file():
                    return cand.read_bytes()
        return b""

    monkeypatch.setattr(seed_module, "classify", deterministic_classify)
    monkeypatch.setattr(dedupe_module, "_resolve_photo_bytes", test_resolve_photo_bytes)
    monkeypatch.setattr(
        dedupe_module,
        "_call_llm_vision_judge",
        lambda _a, _b: {
            "same_issue": True,
            "reason": "Both angles show the same flooded underpass.",
        },
    )
    resp = client.post("/seed/scenario?use_cache=false")
    assert resp.status_code == 200
    body = resp.json()
    assert body["reports_processed"] == 27
    # 25 flooded underpass reports merge into 1 ticket; pothole & open_manhole stay separate -> 3 tickets!
    assert body["tickets_count"] == 3
    tickets = client.get("/tickets").json()
    assert tickets[0]["category"] == "open_manhole"
    assert tickets[0]["danger"] is True
    underpass = next(t for t in tickets if t["category"] == "waterlogging")
    assert underpass["report_count"] == 25


def test_post_report_merge_increments_count(client, monkeypatch):
    # Create an initial ticket using the stubs.
    first = client.post(
        "/reports",
        data={"lat": "12.9716", "lng": "77.5946", "note_en": "Open manhole near gate"},
    )
    assert first.status_code == 200
    first_ticket_id = first.json()["ticket"]["id"]

    # Simulate classifier + dedupe returning a merge onto the existing ticket.
    monkeypatch.setattr(
        pipeline_module,
        "classify",
        lambda _b, _n: {
            "category": "open_manhole",
            "severity": 5,
            "danger": True,
            "confidence": 0.95,
            "reason": "Open manhole visible on road",
        },
    )
    monkeypatch.setattr(
        pipeline_module,
        "find_duplicate",
        lambda _new, _open: {
            "decision": "merge",
            "ticket_id": first_ticket_id,
            "distance_m": 11.2,
            "similarity": 0.91,
            "reasons": ["11.2 m apart and matching description"],
        },
    )

    second = client.post(
        "/reports",
        data={"lat": "12.9717", "lng": "77.5946", "note_en": "Same open manhole"},
    )
    assert second.status_code == 200
    body = second.json()
    assert body["ticket"]["id"] == first_ticket_id
    assert body["ticket"]["report_count"] == 2
    assert body["ticket"]["danger"] is True
    assert body["ticket"]["sla_hours"] == 4
    # danger(1000) + severity(500) + report_count=2 (4) = 1504
    assert body["ticket"]["priority_score"] >= 1504.0
    assert any("Merged into ticket" in r for r in body["decision_reasons"])


def test_post_report_review_sets_needs_review(client, monkeypatch):
    monkeypatch.setattr(
        pipeline_module,
        "find_duplicate",
        lambda _new, _open: {
            "decision": "review",
            "ticket_id": None,
            "distance_m": 44.0,
            "similarity": 0.62,
            "reasons": ["Borderline distance 44 m and medium text similarity"],
        },
    )

    resp = client.post(
        "/reports",
        data={"lat": "12.9720", "lng": "77.5950", "note_en": "Road crack near corner"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["ticket"]["needs_review"] is True
    assert body["ticket"]["status"] == "needs_review"
    assert any("needs_review=True" in r for r in body["decision_reasons"])

    queue = client.get("/review-queue").json()
    assert any(t["id"] == body["ticket"]["id"] for t in queue)


def test_post_report_handles_classifier_error_gracefully(client, monkeypatch):
    def fail_classify(_b, _n):
        raise RuntimeError("429 quota exceeded")

    monkeypatch.setattr(pipeline_module, "classify", fail_classify)
    resp = client.post(
        "/reports",
        data={"lat": "12.9716", "lng": "77.5946", "note_en": "Broken streetlight"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["ticket"]["needs_review"] is True
    assert body["ticket"]["category"] == "unclear"
    assert any("429 quota exceeded" in r for r in body["decision_reasons"])


def test_patch_ticket_json_and_after_photo(client, monkeypatch):
    seed_resp = client.post("/seed/reset")
    assert seed_resp.status_code == 200
    assert seed_resp.json()["seeded_tickets"] == 3

    bad_status = client.patch("/tickets/1", json={"status": "not_a_status"})
    assert bad_status.status_code == 400

    patch_json = client.patch(
        "/tickets/1",
        json={"status": "assigned", "resolution_note": "Assigned to ward engineer"},
    )
    assert patch_json.status_code == 200
    assert patch_json.json()["status"] == "assigned"

    patch_json = client.patch(
        "/tickets/1",
        json={"status": "in_progress", "resolution_note": "Crew en route"},
    )
    assert patch_json.status_code == 200
    assert patch_json.json()["status"] == "in_progress"
    assert patch_json.json()["sla_breached"] is False

    # Unverified after_photo (no valid image/GPS) -> routed to needs_review instead of closing.
    unverified_photo = client.patch(
        "/tickets/1",
        data={"status": "resolved", "resolution_note": "Manhole cover replaced"},
        files={"after_photo": ("after.jpg", b"after-bytes", "image/jpeg")},
    )
    assert unverified_photo.status_code == 200
    flagged = unverified_photo.json()
    assert flagged["status"] == "needs_review"
    assert flagged["needs_review"] is True
    assert flagged["resolved_at"] is None
    assert flagged["after_photo_url"].startswith("/uploads/")
    assert flagged["review_reason"]

    # Accepted proof-of-fix -> closes ticket cleanly.
    monkeypatch.setattr(
        main_module,
        "verify_proof_of_fix",
        lambda *_args, **_kwargs: {
            "accepted": True,
            "status": "accepted",
            "distance_m": 8.0,
            "visual_match": True,
            "reason": "Proof verified within 8 m",
        },
    )
    patch_photo = client.patch(
        "/tickets/1",
        data={"status": "resolved", "resolution_note": "Manhole cover replaced"},
        files={"after_photo": ("after.jpg", b"after-bytes", "image/jpeg")},
    )
    assert patch_photo.status_code == 200
    patched = patch_photo.json()
    assert patched["status"] == "resolved"
    assert patched["resolved_at"] is not None
    assert patched["after_photo_url"].startswith("/uploads/")

    reopen = client.patch("/tickets/1", json={"status": "open"})
    assert reopen.status_code == 200
    assert reopen.json()["resolved_at"] is None


def test_sla_breached_detection_and_endpoint_visibility(client, monkeypatch):
    base_time = datetime(2026, 12, 16, 6, 0, 0, tzinfo=timezone.utc)
    past_due_ticket = Ticket(
        title="Old open manhole",
        category="open_manhole",
        severity=5,
        danger=True,
        status="open",
        lat=12.97,
        lng=77.59,
        sla_hours=4,
        sla_deadline=base_time - timedelta(minutes=30),
        created_at=base_time - timedelta(hours=5),
        updated_at=base_time - timedelta(hours=5),
    )
    assert is_ticket_sla_breached(past_due_ticket, now=base_time) is True

    on_time_resolved = Ticket(
        title="Resolved on time",
        category="pothole",
        severity=2,
        danger=False,
        status="resolved",
        lat=12.97,
        lng=77.59,
        sla_hours=72,
        sla_deadline=base_time + timedelta(hours=10),
        created_at=base_time - timedelta(hours=2),
        updated_at=base_time,
        resolved_at=base_time,
    )
    assert is_ticket_sla_breached(on_time_resolved, now=base_time + timedelta(hours=20)) is False

    rejected_ticket = Ticket(
        title="Rejected duplicate",
        category="other",
        severity=1,
        danger=False,
        status="rejected",
        lat=12.97,
        lng=77.59,
        sla_hours=168,
        sla_deadline=base_time - timedelta(hours=1),
        created_at=base_time - timedelta(days=8),
        updated_at=base_time,
    )
    assert is_ticket_sla_breached(rejected_ticket, now=base_time) is False

    # End-to-end check: advance clock past a seeded 4h danger SLA via monkeypatched utcnow.
    client.post("/seed/reset")
    future_now = datetime.now(timezone.utc) + timedelta(hours=6)
    monkeypatch.setattr("backend.models.utcnow", lambda: future_now)
    monkeypatch.setattr("backend.pipeline.utcnow", lambda: future_now)
    monkeypatch.setattr("backend.main.utcnow", lambda: future_now)

    tickets = client.get("/tickets").json()
    danger_ticket = next(t for t in tickets if t["danger"])
    assert danger_ticket["sla_breached"] is True

    patched = client.patch(f"/tickets/{danger_ticket['id']}", json={"status": "in_progress"})
    assert patched.status_code == 200
    assert patched.json()["sla_breached"] is True


def test_review_queue_and_resolve(client):
    client.post("/seed/reset")
    queue = client.get("/review-queue").json()
    assert len(queue) == 1
    review_id = queue[0]["id"]

    resolve_resp = client.post(
        f"/review/{review_id}",
        json={"action": "split", "severity": 4, "note": "Confirmed separate pothole"},
    )
    assert resolve_resp.status_code == 200
    resolved = resolve_resp.json()
    assert resolved["action"] == "split"
    assert resolved["ticket"]["status"] == "open"
    assert resolved["ticket"]["needs_review"] is False
    assert resolved["ticket"]["sla_hours"] == 24


def test_transcribe_validation_missing_env_rate_limit_and_success(client, monkeypatch):
    # Unsupported format -> 400
    bad_fmt = client.post(
        "/transcribe",
        files={"audio": ("note.txt", b"hello", "text/plain")},
    )
    assert bad_fmt.status_code == 400

    # Missing env vars -> clear 503 for typed-text fallback
    monkeypatch.delenv("LLM_API_KEY", raising=False)
    monkeypatch.delenv("LLM_MODEL", raising=False)
    no_key = client.post(
        "/transcribe",
        files={"audio": ("voice.webm", b"fake-webm-bytes", "audio/webm")},
    )
    assert no_key.status_code == 503
    assert "LLM_API_KEY" in no_key.json()["detail"]

    monkeypatch.setenv("LLM_API_KEY", "test-key")
    monkeypatch.setenv("LLM_MODEL", "gemini-test-model")

    captured = {}

    class FakeModels:
        def generate_content(self, *, model, contents, config):
            captured["model"] = model
            captured["contents"] = contents
            captured["config"] = config
            return SimpleNamespace(
                text=json.dumps(
                    {
                        "transcript": "यहां बहुत पानी भर गया है",
                        "language": "hi",
                        "language_name": "Hindi",
                    }
                )
            )

    class FakeClient:
        def __init__(self, **kwargs):
            self.models = FakeModels()

    monkeypatch.setattr(pipeline_module.genai, "Client", FakeClient)
    ok_resp = client.post(
        "/transcribe",
        files={"audio": ("voice.wav", b"RIFF0000WAVE", "audio/wav")},
    )
    assert ok_resp.status_code == 200
    body = ok_resp.json()
    assert body["transcript"] == "यहां बहुत पानी भर गया है"
    assert body["language"] == "hi"
    assert body["model"] == "gemini-test-model"
    assert captured["model"] == "gemini-test-model"

    # Rate limit (429) without Groq fallback -> clear 429 error so frontend falls back to typing
    monkeypatch.delenv("GROQ_API_KEY", raising=False)
    monkeypatch.delenv("GROQ_WHISPER_MODEL", raising=False)

    class RateLimitModels:
        def generate_content(self, **_kwargs):
            raise RuntimeError("429 RESOURCE_EXHAUSTED")

    class RateLimitClient:
        def __init__(self, **_kwargs):
            self.models = RateLimitModels()

    monkeypatch.setattr(pipeline_module.genai, "Client", RateLimitClient)
    rl_resp = client.post(
        "/transcribe",
        files={"audio": ("voice.webm", b"fake-webm", "audio/webm")},
    )
    assert rl_resp.status_code == 429
    assert "rate-limited" in rl_resp.json()["detail"].lower()

    # Rate limit (429) WITH Groq fallback configured -> succeeds via Groq Whisper
    monkeypatch.setenv("GROQ_API_KEY", "test-groq-key")
    monkeypatch.setenv("GROQ_WHISPER_MODEL", "whisper-large-v3-turbo")

    def fake_groq_post(*_args, **_kwargs):
        return SimpleNamespace(
            status_code=200,
            json=lambda: {"text": "Manhole open near corner", "language": "english"},
        )

    monkeypatch.setattr(pipeline_module.httpx, "post", fake_groq_post)
    fallback_resp = client.post(
        "/transcribe",
        files={"audio": ("voice.webm", b"fake-webm", "audio/webm")},
    )
    assert fallback_resp.status_code == 200
    assert fallback_resp.json()["transcript"] == "Manhole open near corner"
    assert fallback_resp.json()["model"] == "whisper-large-v3-turbo"


def test_seed_scenario_missing_and_image_hash_cache(client, tmp_path, monkeypatch):
    # Missing seed/ folder -> honest 404
    missing_dir = tmp_path / "no_seed"
    monkeypatch.setattr(main_module, "SEED_DIR", missing_dir)
    missing_resp = client.post("/seed/scenario")
    assert missing_resp.status_code == 404

    # Build a 27-report demo scenario in a temp seed/ folder
    seed_dir = tmp_path / "seed"
    seed_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(main_module, "SEED_DIR", seed_dir)

    manifest = []
    for i in range(25):
        img_name = f"underpass_{i}.jpg"
        (seed_dir / img_name).write_bytes(f"flooded-angle-{i}".encode("utf-8"))
        manifest.append(
            {
                "photo": img_name,
                "lat": 12.9752 + i * 0.00001,
                "lng": 77.6012,
                "note": "Underpass flooded",
                "note_en": "Underpass flooded",
                "language": "en",
                "ward": "Ward 110",
            }
        )

    # Reused internet photo (exact same bytes as underpass_0.jpg) + open manhole 300 m away
    (seed_dir / "reused.jpg").write_bytes(b"flooded-angle-0")
    manifest.append(
        {
            "photo": "reused.jpg",
            "lat": 12.9752,
            "lng": 77.6012,
            "note": "Flooded road",
            "note_en": "Flooded road",
            "language": "en",
        }
    )
    (seed_dir / "manhole.jpg").write_bytes(b"open-manhole-photo")
    manifest.append(
        {
            "photo": "manhole.jpg",
            "lat": 12.9779,
            "lng": 77.6012,
            "note": "Open manhole 300m away",
            "note_en": "Open manhole 300m away",
            "language": "en",
        }
    )
    (seed_dir / "scenario.json").write_text(json.dumps(manifest), encoding="utf-8")

    classify_calls = {"count": 0}

    def fake_real_classify(_bytes, note_en):
        classify_calls["count"] += 1
        if "manhole" in note_en.lower():
            return {
                "category": "open_manhole",
                "severity": 5,
                "danger": True,
                "confidence": 0.96,
                "reason": "Open manhole",
            }
        return {
            "category": "waterlogging",
            "severity": 4,
            "danger": False,
            "confidence": 0.90,
            "reason": "Flooded underpass",
        }

    monkeypatch.setattr(seed_module, "classify", fake_real_classify)

    # First run: 26 unique image hashes (underpass_0..24 + manhole; reused.jpg hits cache!)
    first_run = client.post("/seed/scenario")
    assert first_run.status_code == 200
    body1 = first_run.json()
    assert body1["reports_processed"] == 27
    assert body1["cache_hits"] == 1
    assert classify_calls["count"] == 26

    # Second run: all 27 reports hit the image-hash cache (0 new classify calls)
    second_run = client.post("/seed/scenario")
    assert second_run.status_code == 200
    body2 = second_run.json()
    assert body2["reports_processed"] == 27
    assert body2["cache_hits"] == 27
    assert classify_calls["count"] == 26


def test_loopholes_validation_malformed_outputs_review_sla_and_nested_seed(
    client, tmp_path, monkeypatch
):
    # 1. Invalid GPS coordinates (out of bounds and NaN) -> 422
    assert client.post("/reports", data={"lat": "95.0", "lng": "77.5"}).status_code == 422
    assert client.post("/reports", data={"lat": "nan", "lng": "77.5"}).status_code == 422

    # 2. Oversized file -> 413
    monkeypatch.setattr(main_module, "MAX_UPLOAD_BYTES", 10)
    too_big = client.post(
        "/reports",
        data={"lat": "12.97", "lng": "77.59"},
        files={"photo": ("big.jpg", b"0123456789abcdef", "image/jpeg")},
    )
    assert too_big.status_code == 413

    # 3. Malformed classifier/dedupe return types never crash POST /reports with 500
    monkeypatch.setattr(
        pipeline_module,
        "classify",
        lambda _b, _n: {
            "category": "pothole",
            "severity": "not-an-int",
            "confidence": None,
            "reason": "Malformed test payload",
        },
    )
    monkeypatch.setattr(
        pipeline_module,
        "find_duplicate",
        lambda _new, _open: {
            "decision": "merge",
            "ticket_id": "bad-id",
            "distance_m": float("nan"),
            "similarity": float("inf"),
            "reasons": ["Malformed id and float"],
        },
    )
    safe_resp = client.post(
        "/reports",
        data={"lat": "12.97", "lng": "77.59", "note": "Pothole"},
    )
    assert safe_resp.status_code == 200
    safe_body = safe_resp.json()
    assert safe_body["ticket"]["needs_review"] is True
    assert safe_body["report"]["dedupe_distance_m"] is None

    # 4. PATCH rejects malformed JSON and empty after_photo; resolved tickets exit review queue
    bad_json = client.patch(
        f"/tickets/{safe_body['ticket']['id']}",
        content="{bad-json",
        headers={"Content-Type": "application/json"},
    )
    assert bad_json.status_code == 400

    empty_photo = client.patch(
        f"/tickets/{safe_body['ticket']['id']}",
        data={"status": "resolved"},
        files={"after_photo": ("empty.jpg", b"", "image/jpeg")},
    )
    assert empty_photo.status_code == 400

    # Approve review ticket with severity 5 -> sla_deadline tightens from 168h to 24h
    old_deadline = safe_body["ticket"]["sla_deadline"]
    approved = client.post(
        f"/review/{safe_body['ticket']['id']}",
        json={"action": "approve", "severity": 5, "note": "Verified severe"},
    )
    assert approved.status_code == 200
    assert approved.json()["ticket"]["sla_hours"] == 24
    assert approved.json()["ticket"]["sla_deadline"] != old_deadline

    # Resolving removes it from active /review-queue even if flagged earlier
    client.patch(f"/tickets/{safe_body['ticket']['id']}", json={"status": "resolved"})
    assert all(
        t["id"] != safe_body["ticket"]["id"] for t in client.get("/review-queue").json()
    )

    # 5. P3 nested demo_scenarios.json format works end-to-end
    seed_dir = tmp_path / "p3_seed"
    seed_dir.mkdir(parents=True, exist_ok=True)
    for name in (
        "demo_underpass_angle1.jpg",
        "demo_underpass_angle2.jpg",
        "demo_pothole_street.jpg",
        "demo_garbage_street.jpg",
        "demo_open_manhole_300m.jpg",
        "sample_pothole_no_exif.jpg",
    ):
        (seed_dir / name).write_bytes(name.encode("utf-8"))

    nested_manifest = {
        "scenarios": [
            {
                "id": "underpass_cluster",
                "center": {"lat": 12.9716, "lng": 77.5946},
                "photo_files": ["seed/demo_underpass_angle1.jpg", "seed/demo_underpass_angle2.jpg"],
                "sample_notes": ["Flooded underpass"],
            },
            {
                "id": "same_street_different_issues",
                "reports": [
                    {"lat": 12.9725, "lng": 77.5955, "photo_file": "seed/demo_pothole_street.jpg", "note_en": "Pothole"},
                    {"lat": 12.9726, "lng": 77.5955, "photo_file": "seed/demo_garbage_street.jpg", "note_en": "Garbage"},
                ],
            },
            {
                "id": "open_manhole_300m",
                "lat": 12.9743,
                "lng": 77.5946,
                "note_en": "Open manhole",
                "photo_file": "seed/demo_open_manhole_300m.jpg",
            },
            {
                "id": "reused_photo_different_location",
                "first_location": {"lat": 12.9716, "lng": 77.5946},
                "second_location": {"lat": 12.9765, "lng": 77.6012},
                "photo_file": "seed/demo_underpass_angle1.jpg",
            },
            {
                "id": "no_exif_soft_signal",
                "lat": 12.9716,
                "lng": 77.5946,
                "photo_file": "seed/sample_pothole_no_exif.jpg",
            },
        ]
    }
    (seed_dir / "demo_scenarios.json").write_text(json.dumps(nested_manifest), encoding="utf-8")
    monkeypatch.setattr(main_module, "SEED_DIR", seed_dir)
    monkeypatch.setattr(
        seed_module,
        "classify",
        lambda _b, n: {
            "category": "open_manhole" if "manhole" in n.lower() else "waterlogging",
            "severity": 5 if "manhole" in n.lower() else 4,
            "danger": "manhole" in n.lower(),
            "confidence": 0.9,
            "reason": "Test classify",
        },
    )
    nested_resp = client.post("/seed/scenario")
    assert nested_resp.status_code == 200
    assert nested_resp.json()["reports_processed"] == 30
