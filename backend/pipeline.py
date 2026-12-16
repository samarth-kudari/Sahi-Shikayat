"""Triage pipeline orchestration, SLA rules, and priority scoring."""

import json
from datetime import datetime, timedelta, timezone
from typing import Optional

from sqlmodel import Session, select

from backend.classifier import classify
from backend.dedupe import find_duplicate
from backend.models import Report, Ticket, report_to_dict, ticket_to_dict, utcnow
from backend.photo_check import check_photo

CATEGORIES = {
    "pothole",
    "garbage",
    "waterlogging",
    "streetlight",
    "open_manhole",
    "live_wire",
    "fallen_tree",
    "other",
    "unclear",
}
DANGER_CATEGORIES = {"open_manhole", "live_wire"}
OPEN_STATUSES = {"open", "in_progress", "needs_review"}
VALID_STATUSES = {"open", "in_progress", "resolved", "needs_review", "rejected"}


def compute_sla_hours(severity: int, danger: bool) -> int:
    """Return SLA window in hours per SPEC.md (danger 4h; 4-5 24h; 2-3 72h; 1 7d)."""
    if danger:
        return 4
    if severity >= 4:
        return 24
    if severity >= 2:
        return 72
    return 168


def compute_priority(
    danger: bool,
    severity: int,
    report_count: int,
    age_hours: float = 0.0,
) -> float:
    """Priority formula: danger*1000 + severity*100 + min(report_count,50)*2 + age_hours*0.5."""
    clamped_age = max(0.0, age_hours)
    capped_reports = min(max(report_count, 0), 50)
    return (1 if danger else 0) * 1000 + severity * 100 + capped_reports * 2 + clamped_age * 0.5


def ticket_age_hours(created_at: datetime, now: Optional[datetime] = None) -> float:
    """Compute non-negative age in hours since ticket creation."""
    current = now or utcnow()
    if current.tzinfo is None:
        current = current.replace(tzinfo=timezone.utc)
    created = created_at if created_at.tzinfo is not None else created_at.replace(tzinfo=timezone.utc)
    return max(0.0, (current - created).total_seconds() / 3600.0)


def refresh_ticket_priority(ticket: Ticket, now: Optional[datetime] = None) -> float:
    """Update ticket.priority in-place from its current age and report count."""
    age = ticket_age_hours(ticket.created_at, now=now)
    ticket.priority = compute_priority(ticket.danger, ticket.severity, ticket.report_count, age)
    return ticket.priority


def normalize_flags(raw_flags: Optional[list]) -> list[dict]:
    """Normalize fake-photo flags whether P3 returns plain codes or {code, reason} dicts."""
    normalized = []
    for item in raw_flags or []:
        if isinstance(item, dict):
            normalized.append(
                {
                    "code": str(item.get("code", "UNKNOWN")),
                    "reason": str(item.get("reason", "")),
                }
            )
        else:
            normalized.append({"code": str(item), "reason": str(item)})
    return normalized


def _build_title(category: str, note_en: str) -> str:
    label = category.replace("_", " ").title()
    snippet = (note_en or "").strip()
    if snippet:
        short = snippet[:60] + ("..." if len(snippet) > 60 else "")
        return f"{label}: {short}"
    return f"{label} issue reported"


def process_report(
    session: Session,
    *,
    image_bytes: bytes,
    photo_url: str,
    note: str,
    note_en: str,
    language: str,
    lat: float,
    lng: float,
    ward: str = "",
    address_hint: str = "",
) -> dict:
    """Run check_photo -> classify -> find_duplicate and persist Ticket + Report."""
    now = utcnow()
    effective_note_en = (note_en or note).strip()

    # 1. Fake-photo soft check against previously seen hashes.
    known_hashes = [
        h
        for h in session.exec(select(Report.photo_hash).where(Report.photo_hash != "")).all()
        if h
    ]
    photo_result = check_photo(image_bytes, lat, lng, known_hashes)
    flags = normalize_flags(photo_result.get("flags"))
    photo_score = int(photo_result.get("score", 100))
    exif = photo_result.get("exif") or {}
    photo_hash = str(photo_result.get("phash") or "")

    # 2. AI classification with strict category & danger enforcement.
    cls_result = classify(image_bytes, effective_note_en)
    category = str(cls_result.get("category", "unclear")).lower()
    if category not in CATEGORIES:
        category = "unclear"
    severity = max(1, min(5, int(cls_result.get("severity", 1))))
    danger = bool(cls_result.get("danger", False)) or (category in DANGER_CATEGORIES)
    confidence = max(0.0, min(1.0, float(cls_result.get("confidence", 0.0))))
    ai_reason = str(cls_result.get("reason", ""))

    # 3. Duplicate detection against currently open tickets.
    open_tickets_rows = session.exec(
        select(Ticket).where(Ticket.status.in_(list(OPEN_STATUSES)))  # type: ignore[attr-defined]
    ).all()
    open_tickets_payload = [
        {
            "id": t.id,
            "lat": t.lat,
            "lng": t.lng,
            "category": t.category,
            "danger": t.danger,
            "title": t.title,
            "ai_reason": t.ai_reason,
            "status": t.status,
        }
        for t in open_tickets_rows
    ]
    new_report_payload = {
        "lat": lat,
        "lng": lng,
        "category": category,
        "danger": danger,
        "note_en": effective_note_en,
        "photo_hash": photo_hash,
    }
    dedupe_result = find_duplicate(new_report_payload, open_tickets_payload)
    decision = str(dedupe_result.get("decision", "new")).lower()
    if decision not in {"merge", "new", "review"}:
        decision = "review"
    matched_ticket_id = dedupe_result.get("ticket_id")
    distance_m = dedupe_result.get("distance_m")
    similarity = dedupe_result.get("similarity")
    dedupe_reasons = [str(r) for r in (dedupe_result.get("reasons") or [])]

    # 4. Create or merge Ticket; borderline cases go to review, never silently merged.
    ticket: Optional[Ticket] = None
    if decision == "merge" and matched_ticket_id is not None:
        ticket = session.get(Ticket, int(matched_ticket_id))
        if ticket is None:
            decision = "review"
            dedupe_reasons.append(
                f"Matched ticket {matched_ticket_id} was not found; routed to review."
            )

    if ticket is not None and decision == "merge":
        ticket.report_count += 1
        # Escalate severity/danger and tighten SLA if a new report reveals higher risk.
        if danger and not ticket.danger:
            ticket.danger = True
        if severity > ticket.severity:
            ticket.severity = severity
        new_sla = compute_sla_hours(ticket.severity, ticket.danger)
        if new_sla < ticket.sla_hours:
            ticket.sla_hours = new_sla
            ticket.sla_deadline = ticket.created_at + timedelta(hours=new_sla)
        if not ticket.primary_photo_url and photo_url:
            ticket.primary_photo_url = photo_url
        ticket.updated_at = now
        refresh_ticket_priority(ticket, now=now)
        session.add(ticket)
        session.commit()
        session.refresh(ticket)
    else:
        needs_review = decision == "review"
        review_reason = ""
        if needs_review:
            candidate_note = (
                f"Possible match to ticket #{matched_ticket_id}. "
                if matched_ticket_id is not None
                else ""
            )
            review_reason = candidate_note + "; ".join(dedupe_reasons)

        sla_hours = compute_sla_hours(severity, danger)
        ticket = Ticket(
            title=_build_title(category, effective_note_en),
            category=category,
            severity=severity,
            danger=danger,
            confidence=confidence,
            ai_reason=ai_reason,
            status="needs_review" if needs_review else "open",
            needs_review=needs_review,
            review_reason=review_reason,
            lat=lat,
            lng=lng,
            address_hint=address_hint,
            ward=ward,
            report_count=1,
            priority=compute_priority(danger, severity, report_count=1, age_hours=0.0),
            sla_hours=sla_hours,
            sla_deadline=now + timedelta(hours=sla_hours),
            created_at=now,
            updated_at=now,
            primary_photo_url=photo_url or None,
        )
        session.add(ticket)
        session.commit()
        session.refresh(ticket)

    # 5. Persist the individual citizen Report linked to the Ticket.
    report = Report(
        ticket_id=ticket.id,
        note=note,
        note_en=effective_note_en,
        language=language,
        lat=lat,
        lng=lng,
        photo_url=photo_url,
        photo_hash=photo_hash,
        photo_score=photo_score,
        fake_flags_json=json.dumps(flags),
        exif_json=json.dumps(exif),
        category=category,
        severity=severity,
        danger=danger,
        confidence=confidence,
        ai_reason=ai_reason,
        dedupe_decision=decision,
        dedupe_distance_m=distance_m,
        dedupe_similarity=similarity,
        dedupe_reasons_json=json.dumps(dedupe_reasons),
        created_at=now,
    )
    session.add(report)
    session.commit()
    session.refresh(report)

    return {
        "ticket": ticket_to_dict(ticket),
        "report": report_to_dict(report),
        "photo_check": photo_result,
        "classification": cls_result,
        "dedupe": dedupe_result,
    }
