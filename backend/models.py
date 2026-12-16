"""SQLModel database models, SQLite engine setup, and serialization helpers."""

import json
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from dotenv import load_dotenv
from sqlalchemy import text
from sqlmodel import Field, Session, SQLModel, create_engine

# Load backend/.env first, then project root .env if present (override=False preserves shell env).
_BACKEND_DIR = Path(__file__).resolve().parent
load_dotenv(_BACKEND_DIR / ".env")
load_dotenv(_BACKEND_DIR.parent / ".env")

DATABASE_URL = os.getenv("DATABASE_URL", "sqlite:///./civic.db")

# SQLite requires check_same_thread=False when FastAPI handles concurrent requests.
connect_args = {"check_same_thread": False} if DATABASE_URL.startswith("sqlite") else {}
engine = create_engine(DATABASE_URL, echo=False, connect_args=connect_args)


def utcnow() -> datetime:
    """Return timezone-aware UTC datetime required by SQLModel's UTCDateTime columns."""
    return datetime.now(timezone.utc)


class Ticket(SQLModel, table=True):
    """Aggregated civic issue tracked by ward officers on the map and dashboard."""

    id: Optional[int] = Field(default=None, primary_key=True)
    title: str
    category: str = Field(default="unclear", index=True)
    severity: int = Field(default=1)
    danger: bool = Field(default=False, index=True)
    confidence: float = Field(default=0.0)
    ai_reason: str = Field(default="")
    status: str = Field(default="open", index=True)
    needs_review: bool = Field(default=False, index=True)
    review_reason: str = Field(default="")
    lat: float
    lng: float
    address_hint: str = Field(default="")
    ward: str = Field(default="")
    report_count: int = Field(default=1)
    priority: float = Field(default=0.0, index=True)
    sla_hours: int = Field(default=168)
    sla_deadline: datetime
    sla_breached: bool = Field(default=False, index=True)
    created_at: datetime = Field(default_factory=utcnow)
    updated_at: datetime = Field(default_factory=utcnow)
    resolved_at: Optional[datetime] = None
    primary_photo_url: Optional[str] = None
    after_photo_url: Optional[str] = None
    resolution_note: str = Field(default="")


class Report(SQLModel, table=True):
    """Individual citizen submission linked to a parent Ticket."""

    id: Optional[int] = Field(default=None, primary_key=True)
    ticket_id: Optional[int] = Field(default=None, foreign_key="ticket.id", index=True)
    note: str = Field(default="")
    note_en: str = Field(default="")
    language: str = Field(default="en")
    lat: float
    lng: float
    photo_url: str = Field(default="")
    photo_hash: str = Field(default="", index=True)
    photo_score: int = Field(default=100)
    fake_flags_json: str = Field(default="[]")
    exif_json: str = Field(default="{}")
    category: str = Field(default="unclear")
    severity: int = Field(default=1)
    danger: bool = Field(default=False)
    confidence: float = Field(default=0.0)
    ai_reason: str = Field(default="")
    dedupe_decision: str = Field(default="new")
    dedupe_distance_m: Optional[float] = None
    dedupe_similarity: Optional[float] = None
    dedupe_reasons_json: str = Field(default="[]")
    created_at: datetime = Field(default_factory=utcnow)


def create_db_and_tables(target_engine=None) -> None:
    """Create SQLite tables and add missing columns on existing local dev databases."""
    eng = target_engine or engine
    SQLModel.metadata.create_all(eng)
    if str(eng.url).startswith("sqlite"):
        with eng.begin() as conn:
            cols = {row[1] for row in conn.execute(text("PRAGMA table_info(ticket)")).fetchall()}
            if "sla_breached" not in cols:
                conn.execute(
                    text("ALTER TABLE ticket ADD COLUMN sla_breached BOOLEAN NOT NULL DEFAULT 0")
                )


def get_session():
    """FastAPI dependency yielding a scoped SQLModel session."""
    with Session(engine) as session:
        yield session


def _safe_json_loads(raw: str, fallback):
    try:
        return json.loads(raw) if raw else fallback
    except json.JSONDecodeError:
        return fallback


def _as_utc(dt: datetime) -> datetime:
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


def _iso_utc(dt: datetime) -> str:
    return _as_utc(dt).astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def is_ticket_sla_breached(ticket: Ticket, now: Optional[datetime] = None) -> bool:
    """Return True when SLA deadline has passed before resolution (rejected tickets never breach)."""
    if ticket.status == "rejected":
        return False
    current = _as_utc(now or utcnow())
    deadline = _as_utc(ticket.sla_deadline)
    if ticket.status == "resolved" and ticket.resolved_at is not None:
        return _as_utc(ticket.resolved_at) > deadline
    return current > deadline


def report_to_dict(report: Report) -> dict:
    """Serialize a Report row with parsed JSON fields for API responses."""
    return {
        "id": report.id,
        "ticket_id": report.ticket_id,
        "note": report.note,
        "note_en": report.note_en,
        "language": report.language,
        "lat": report.lat,
        "lng": report.lng,
        "photo_url": report.photo_url,
        "photo_hash": report.photo_hash,
        "photo_score": report.photo_score,
        "fake_flags": _safe_json_loads(report.fake_flags_json, []),
        "exif": _safe_json_loads(report.exif_json, {}),
        "category": report.category,
        "severity": report.severity,
        "danger": report.danger,
        "confidence": report.confidence,
        "ai_reason": report.ai_reason,
        "dedupe_decision": report.dedupe_decision,
        "dedupe_distance_m": report.dedupe_distance_m,
        "dedupe_similarity": report.dedupe_similarity,
        "dedupe_reasons": _safe_json_loads(report.dedupe_reasons_json, []),
        "created_at": _iso_utc(report.created_at),
    }


def ticket_to_dict(ticket: Ticket, reports: Optional[list[Report]] = None) -> dict:
    """Serialize a Ticket row and optionally embed its linked citizen reports."""
    priority_val = round(ticket.priority, 2)
    sla_iso = _iso_utc(ticket.sla_deadline)
    sla_breached = is_ticket_sla_breached(ticket)
    payload = {
        "id": ticket.id,
        "title": ticket.title,
        "category": ticket.category,
        "severity": ticket.severity,
        "danger": ticket.danger,
        "confidence": ticket.confidence,
        "ai_reason": ticket.ai_reason,
        "status": ticket.status,
        "needs_review": ticket.needs_review,
        "review_reason": ticket.review_reason,
        "lat": ticket.lat,
        "lng": ticket.lng,
        "address_hint": ticket.address_hint,
        "ward": ticket.ward,
        "report_count": ticket.report_count,
        "priority": priority_val,
        "priority_score": priority_val,
        "sla_hours": ticket.sla_hours,
        "sla_deadline": sla_iso,
        "sla_due": sla_iso,
        "sla_breached": sla_breached,
        "created_at": _iso_utc(ticket.created_at),
        "updated_at": _iso_utc(ticket.updated_at),
        "resolved_at": _iso_utc(ticket.resolved_at) if ticket.resolved_at else None,
        "primary_photo_url": ticket.primary_photo_url,
        "after_photo_url": ticket.after_photo_url,
        "resolution_note": ticket.resolution_note,
    }
    if reports is not None:
        payload["reports"] = [report_to_dict(r) for r in reports]
    return payload
