"""FastAPI application entrypoint for Sahi-Shikayat civic issue triage."""

import json
import math
import uuid
from contextlib import asynccontextmanager
from datetime import timedelta
from pathlib import Path
from typing import Optional

from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from sqlmodel import Session, select

from backend.models import (
    Report,
    Ticket,
    create_db_and_tables,
    get_session,
    ticket_to_dict,
    utcnow,
)
from backend.photo_check import verify_proof_of_fix
from backend.pipeline import (
    CATEGORIES,
    DANGER_CATEGORIES,
    VALID_STATUSES,
    TranscriptionError,
    compute_sla_hours,
    process_report,
    refresh_ticket_priority,
    transcribe_audio,
)
from backend.seed import load_seed_scenario, reset_and_seed

UPLOADS_DIR = Path("uploads")
SEED_DIR = Path("seed")
MAX_UPLOAD_BYTES = 15 * 1024 * 1024
UPLOADS_DIR.mkdir(parents=True, exist_ok=True)


@asynccontextmanager
async def lifespan(_: FastAPI):
    """Ensure SQLite tables and upload folder exist before serving requests."""
    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    create_db_and_tables()
    yield


app = FastAPI(
    title="Sahi-Shikayat API",
    description="Civic issue triage backend with fake-photo defence and deduplication.",
    version="0.1.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:4173",
        "http://127.0.0.1:4173",
    ],
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)(:\d+)?$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.mount("/uploads", StaticFiles(directory=str(UPLOADS_DIR)), name="uploads")


class ReviewDecision(BaseModel):
    """Officer decision payload for resolving a borderline review ticket."""

    action: str  # "approve" | "merge" | "reject"
    target_ticket_id: Optional[int] = None
    category: Optional[str] = None
    severity: Optional[int] = None
    note: str = ""


def _save_upload(upload: Optional[UploadFile], raw_bytes: bytes) -> str:
    """Persist uploaded bytes under uploads/ with a collision-safe filename."""
    if upload is None or not raw_bytes:
        return ""
    if len(raw_bytes) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Uploaded file exceeds 15 MB limit.")
    suffix = Path(upload.filename or "photo.jpg").suffix or ".jpg"
    safe_suffix = "".join(ch for ch in suffix if ch.isalnum() or ch == ".")[:10] or ".jpg"
    filename = f"{uuid.uuid4().hex}{safe_suffix}"
    dest = UPLOADS_DIR / filename
    dest.write_bytes(raw_bytes)
    return f"/uploads/{filename}"


def _resolve_audio_mime(upload: UploadFile) -> str:
    """Normalize uploaded audio MIME type to audio/webm or audio/wav, rejecting unsupported types."""
    raw_ct = (upload.content_type or "").split(";")[0].strip().lower()
    ext = Path(upload.filename or "").suffix.lower()
    if raw_ct in {"audio/webm", "video/webm"} or ext == ".webm":
        return "audio/webm"
    if raw_ct in {"audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave"} or ext == ".wav":
        return "audio/wav"
    raise HTTPException(
        status_code=400,
        detail="Unsupported audio format. Please upload a .webm or .wav recording.",
    )


@app.get("/health")
def health() -> dict:
    return {"status": "ok"}


@app.post("/transcribe")
async def transcribe_endpoint(audio: UploadFile = File(...)) -> dict:
    """Transcribe a webm/wav voice note in its exact spoken language via Gemini."""
    mime_type = _resolve_audio_mime(audio)
    audio_bytes = await audio.read()
    if len(audio_bytes) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Uploaded audio exceeds 15 MB limit.")
    try:
        return transcribe_audio(audio_bytes, mime_type)
    except TranscriptionError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc


@app.post("/reports")
async def create_report(
    lat: float = Form(...),
    lng: float = Form(...),
    note: str = Form(""),
    note_en: str = Form(""),
    language: str = Form("en"),
    ward: str = Form(""),
    address_hint: str = Form(""),
    photo: Optional[UploadFile] = File(default=None),
    session: Session = Depends(get_session),
) -> dict:
    """Accept a citizen complaint (GPS + note + optional photo) and run the triage pipeline."""
    if not (math.isfinite(lat) and math.isfinite(lng)) or not (-90.0 <= lat <= 90.0) or not (-180.0 <= lng <= 180.0):
        raise HTTPException(status_code=422, detail="lat/lng coordinates are out of valid range")
    image_bytes = await photo.read() if photo is not None else b""
    photo_url = _save_upload(photo, image_bytes)
    return process_report(
        session,
        image_bytes=image_bytes,
        photo_url=photo_url,
        note=note,
        note_en=note_en,
        language=language,
        lat=lat,
        lng=lng,
        ward=ward,
        address_hint=address_hint,
    )


@app.get("/tickets")
def list_tickets(
    status: Optional[str] = Query(default=None),
    category: Optional[str] = Query(default=None),
    danger: Optional[bool] = Query(default=None),
    session: Session = Depends(get_session),
) -> list[dict]:
    """Return tickets ordered by dynamic priority descending (danger jumps the queue)."""
    stmt = select(Ticket)
    if status:
        stmt = stmt.where(Ticket.status == status)
    if category:
        stmt = stmt.where(Ticket.category == category)
    if danger is not None:
        stmt = stmt.where(Ticket.danger == danger)

    tickets = session.exec(stmt).all()
    now = utcnow()
    for t in tickets:
        refresh_ticket_priority(t, now=now)
    tickets.sort(key=lambda t: t.priority, reverse=True)
    return [ticket_to_dict(t) for t in tickets]


@app.get("/tickets/{ticket_id}")
def get_ticket(ticket_id: int, session: Session = Depends(get_session)) -> dict:
    """Return a single ticket along with all linked citizen reports."""
    ticket = session.get(Ticket, ticket_id)
    if ticket is None:
        raise HTTPException(status_code=404, detail="Ticket not found")
    refresh_ticket_priority(ticket)
    reports = session.exec(
        select(Report).where(Report.ticket_id == ticket_id).order_by(Report.created_at)
    ).all()
    return ticket_to_dict(ticket, reports=reports)


@app.patch("/tickets/{ticket_id}")
async def update_ticket(
    ticket_id: int,
    request: Request,
    session: Session = Depends(get_session),
) -> dict:
    """Update ticket status, resolution note, ward, or upload an after-resolution photo."""
    ticket = session.get(Ticket, ticket_id)
    if ticket is None:
        raise HTTPException(status_code=404, detail="Ticket not found")

    content_type = request.headers.get("content-type", "")
    after_photo: Optional[UploadFile] = None
    if "multipart/form-data" in content_type:
        form = await request.form()
        data = {k: v for k, v in form.items() if not hasattr(v, "read")}
        maybe_file = form.get("after_photo")
        if maybe_file is not None and hasattr(maybe_file, "read"):
            after_photo = maybe_file  # type: ignore[assignment]
    else:
        raw_body = await request.body()
        if raw_body.strip():
            try:
                data = json.loads(raw_body)
            except json.JSONDecodeError as exc:
                raise HTTPException(status_code=400, detail="Invalid JSON payload") from exc
            if not isinstance(data, dict):
                raise HTTPException(status_code=400, detail="JSON body must be an object")
        else:
            data = {}

    now = utcnow()
    requested_status = None
    if "status" in data and data["status"] is not None:
        new_status = str(data["status"]).strip().lower()
        if new_status not in VALID_STATUSES:
            raise HTTPException(status_code=400, detail=f"Invalid status: {new_status}")
        requested_status = new_status
        ticket.status = new_status
        if new_status == "resolved":
            ticket.resolved_at = ticket.resolved_at or now
            ticket.needs_review = False
        elif new_status in {"open", "assigned", "in_progress"}:
            ticket.resolved_at = None
            ticket.needs_review = False
        elif new_status == "needs_review":
            ticket.resolved_at = None
            ticket.needs_review = True

    if "resolution_note" in data and data["resolution_note"] is not None:
        ticket.resolution_note = str(data["resolution_note"])

    if "ward" in data and data["ward"] is not None:
        ticket.ward = str(data["ward"])

    proof_result = None
    if after_photo is not None:
        raw_bytes = await after_photo.read()
        if after_photo.filename and not raw_bytes:
            raise HTTPException(status_code=400, detail="Uploaded after_photo is empty")
        saved_url = _save_upload(after_photo, raw_bytes)
        if saved_url:
            ticket.after_photo_url = saved_url

        if requested_status == "resolved" and raw_bytes:
            before_bytes = b""
            if ticket.primary_photo_url:
                before_path = UPLOADS_DIR / Path(ticket.primary_photo_url).name
                if before_path.is_file():
                    before_bytes = before_path.read_bytes()
            try:
                proof_result = verify_proof_of_fix(
                    raw_bytes,
                    ticket.lat,
                    ticket.lng,
                    original_image_bytes=before_bytes,
                )
            except Exception as exc:
                proof_result = {
                    "accepted": False,
                    "status": "needs_review",
                    "reason": f"Proof-of-fix check failed ({exc}); routed to needs_review.",
                }
            if not proof_result.get("accepted"):
                ticket.status = "needs_review"
                ticket.needs_review = True
                ticket.resolved_at = None
                ticket.review_reason = str(
                    proof_result.get("reason")
                    or "Proof-of-fix check flagged for officer review."
                )

    ticket.updated_at = now
    refresh_ticket_priority(ticket, now=now)
    session.add(ticket)
    session.commit()
    session.refresh(ticket)
    payload = ticket_to_dict(ticket)
    if proof_result is not None:
        payload["proof_of_fix"] = proof_result
    return payload


@app.get("/review-queue")
def get_review_queue(session: Session = Depends(get_session)) -> list[dict]:
    """Return tickets needing human review or carrying soft fake-photo flags."""
    tickets = session.exec(select(Ticket)).all()
    reports = session.exec(select(Report)).all()

    reports_by_ticket: dict[int, list[Report]] = {}
    flagged_ticket_ids: set[int] = set()
    for r in reports:
        if r.ticket_id is None:
            continue
        reports_by_ticket.setdefault(r.ticket_id, []).append(r)
        try:
            parsed_flags = json.loads(r.fake_flags_json or "[]")
        except json.JSONDecodeError:
            parsed_flags = []
        if parsed_flags:
            flagged_ticket_ids.add(r.ticket_id)

    now = utcnow()
    queued: list[Ticket] = []
    for t in tickets:
        if t.status in {"resolved", "rejected"}:
            continue
        if t.needs_review or t.status == "needs_review" or (t.id in flagged_ticket_ids):
            refresh_ticket_priority(t, now=now)
            queued.append(t)

    queued.sort(key=lambda t: t.priority, reverse=True)
    return [ticket_to_dict(t, reports=reports_by_ticket.get(t.id or -1, [])) for t in queued]


@app.post("/review/{ticket_id}")
def review_ticket(
    ticket_id: int,
    decision: ReviewDecision,
    session: Session = Depends(get_session),
) -> dict:
    """Resolve a review-queue ticket by approving, merging into another ticket, or rejecting."""
    ticket = session.get(Ticket, ticket_id)
    if ticket is None:
        raise HTTPException(status_code=404, detail="Ticket not found")

    action = decision.action.lower().strip()
    now = utcnow()

    if action in {"approve", "split"}:
        if decision.category:
            cat = decision.category.lower()
            if cat not in CATEGORIES:
                raise HTTPException(status_code=400, detail=f"Invalid category: {cat}")
            ticket.category = cat
        if decision.severity is not None:
            ticket.severity = max(1, min(5, decision.severity))
        ticket.danger = ticket.danger or (ticket.category in DANGER_CATEGORIES)
        ticket.sla_hours = compute_sla_hours(ticket.severity, ticket.danger)
        ticket.sla_deadline = ticket.created_at + timedelta(hours=ticket.sla_hours)
        ticket.status = "open"
        ticket.needs_review = False
        if decision.note:
            ticket.resolution_note = decision.note
        ticket.updated_at = now
        refresh_ticket_priority(ticket, now=now)
        session.add(ticket)
        session.commit()
        session.refresh(ticket)
        result_label = "split" if action == "split" else "approved"
        return {"action": result_label, "ticket": ticket_to_dict(ticket)}

    if action == "merge":
        if decision.target_ticket_id is None:
            raise HTTPException(status_code=400, detail="target_ticket_id is required to merge")
        if decision.target_ticket_id == ticket_id:
            raise HTTPException(status_code=400, detail="Cannot merge a ticket into itself")
        target = session.get(Ticket, decision.target_ticket_id)
        if target is None:
            raise HTTPException(status_code=404, detail="Target ticket not found")

        linked_reports = session.exec(select(Report).where(Report.ticket_id == ticket_id)).all()
        for r in linked_reports:
            r.ticket_id = target.id
            r.dedupe_decision = "merge"
            session.add(r)

        target.report_count += ticket.report_count
        target.danger = target.danger or ticket.danger
        target.severity = max(target.severity, ticket.severity)
        new_sla_hours = compute_sla_hours(target.severity, target.danger)
        if new_sla_hours < target.sla_hours:
            target.sla_hours = new_sla_hours
            target.sla_deadline = target.created_at + timedelta(hours=new_sla_hours)
        if not target.primary_photo_url and ticket.primary_photo_url:
            target.primary_photo_url = ticket.primary_photo_url
        target.updated_at = now
        refresh_ticket_priority(target, now=now)
        session.add(target)

        # Delete the temporary duplicate shell ticket after moving its reports to target.
        session.delete(ticket)
        session.commit()
        session.refresh(target)
        return {"action": "merged", "ticket": ticket_to_dict(target)}

    if action == "reject":
        ticket.status = "rejected"
        ticket.needs_review = False
        ticket.resolution_note = decision.note or "Rejected during officer review."
        ticket.updated_at = now
        session.add(ticket)
        session.commit()
        session.refresh(ticket)
        return {"action": "rejected", "ticket": ticket_to_dict(ticket)}

    raise HTTPException(status_code=400, detail=f"Unsupported review action: {decision.action}")


@app.post("/seed/reset")
def seed_reset(session: Session = Depends(get_session)) -> dict:
    """Reset SQLite tables and load starter demo tickets."""
    return reset_and_seed(session)


@app.post("/seed/scenario")
def seed_scenario(
    use_cache: bool = Query(default=True),
    reset: bool = Query(default=True),
    session: Session = Depends(get_session),
) -> dict:
    """Run all reports from seed/ through the real pipeline, caching classify() by image hash."""
    try:
        return load_seed_scenario(
            session,
            seed_dir=SEED_DIR,
            uploads_dir=UPLOADS_DIR,
            use_cache=use_cache,
            reset=reset,
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
