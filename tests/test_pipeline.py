"""Deterministic unit and endpoint tests for the P1 backend pipeline."""

import struct

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine

from backend import main as main_module
from backend import pipeline as pipeline_module
from backend.models import get_session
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


def test_post_report_new_with_stubs_and_exif(client):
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


def test_patch_ticket_json_and_after_photo(client):
    seed_resp = client.post("/seed/reset")
    assert seed_resp.status_code == 200
    assert seed_resp.json()["seeded_tickets"] == 3

    patch_json = client.patch(
        "/tickets/1",
        json={"status": "in_progress", "resolution_note": "Crew en route"},
    )
    assert patch_json.status_code == 200
    assert patch_json.json()["status"] == "in_progress"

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


def test_review_queue_and_resolve(client):
    client.post("/seed/reset")
    queue = client.get("/review-queue").json()
    assert len(queue) == 1
    review_id = queue[0]["id"]

    resolve_resp = client.post(
        f"/review/{review_id}",
        json={"action": "approve", "severity": 4, "note": "Confirmed pothole"},
    )
    assert resolve_resp.status_code == 200
    resolved = resolve_resp.json()
    assert resolved["action"] == "approved"
    assert resolved["ticket"]["status"] == "open"
    assert resolved["ticket"]["needs_review"] is False
    assert resolved["ticket"]["sla_hours"] == 24
