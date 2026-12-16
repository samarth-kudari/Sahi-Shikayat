"""Deterministic unit and endpoint tests for the P1 backend skeleton."""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine

from backend import main as main_module
from backend.models import get_session
from backend.pipeline import compute_priority, compute_sla_hours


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


def test_sla_tiers():
    assert compute_sla_hours(severity=1, danger=True) == 4
    assert compute_sla_hours(severity=5, danger=True) == 4
    assert compute_sla_hours(severity=5, danger=False) == 24
    assert compute_sla_hours(severity=4, danger=False) == 24
    assert compute_sla_hours(severity=3, danger=False) == 72
    assert compute_sla_hours(severity=2, danger=False) == 72
    assert compute_sla_hours(severity=1, danger=False) == 168


def test_priority_formula_and_report_cap():
    # danger=True (1000) + severity=4 (400) + min(60, 50)*2 (100) + 10*0.5 (5) = 1505.0
    assert compute_priority(danger=True, severity=4, report_count=60, age_hours=10.0) == 1505.0
    # Danger severity-1 must outrank non-danger severity-5 with 50 reports.
    danger_low = compute_priority(danger=True, severity=1, report_count=1, age_hours=0.0)
    non_danger_high = compute_priority(danger=False, severity=5, report_count=50, age_hours=0.0)
    assert danger_low > non_danger_high


def test_post_report_and_get_tickets(client):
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
        files={"photo": ("test.jpg", b"fake-jpeg-bytes", "image/jpeg")},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["classification"]["is_placeholder"] is True
    assert body["dedupe"]["is_placeholder"] is True
    assert body["photo_check"]["is_placeholder"] is True

    ticket_id = body["ticket"]["id"]
    assert body["ticket"]["primary_photo_url"].startswith("/uploads/")

    list_resp = client.get("/tickets")
    assert list_resp.status_code == 200
    tickets = list_resp.json()
    assert len(tickets) == 1
    assert tickets[0]["id"] == ticket_id

    detail_resp = client.get(f"/tickets/{ticket_id}")
    assert detail_resp.status_code == 200
    detail = detail_resp.json()
    assert len(detail["reports"]) == 1
    assert detail["reports"][0]["language"] == "hi"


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
    assert patch_json.json()["resolution_note"] == "Crew en route"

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

    queue_resp = client.get("/review-queue")
    assert queue_resp.status_code == 200
    queue = queue_resp.json()
    assert len(queue) == 1
    review_id = queue[0]["id"]

    # Approve the review ticket so it moves cleanly out of the review queue.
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
