"""Database reset and starter demo seed data (only run via POST /seed/reset or CLI)."""

import json
from datetime import timedelta

from sqlmodel import Session, delete

from backend.models import Report, Ticket, create_db_and_tables, engine, utcnow
from backend.pipeline import compute_priority, compute_sla_hours


def reset_and_seed(session: Session) -> dict:
    """Clear all reports/tickets and insert realistic starter issues for demo & testing."""
    session.exec(delete(Report))
    session.exec(delete(Ticket))
    session.commit()

    now = utcnow()
    samples = [
        {
            "title": "Open Manhole: Uncovered manhole near school gate",
            "category": "open_manhole",
            "severity": 5,
            "danger": True,
            "confidence": 0.94,
            "ai_reason": "Uncovered road manhole poses immediate fall hazard.",
            "status": "open",
            "needs_review": False,
            "review_reason": "",
            "lat": 12.9716,
            "lng": 77.5946,
            "address_hint": "MG Road Cross, Ward 110",
            "ward": "Ward 110",
            "report_count": 3,
            "age_hours": 1.5,
            "note": "Khula manhole hai school ke paas, bahut khatarnak hai",
            "note_en": "Open manhole near school gate, very dangerous",
            "language": "hi",
            "flags": [],
        },
        {
            "title": "Waterlogging: Underpass flooded after rain",
            "category": "waterlogging",
            "severity": 4,
            "danger": False,
            "confidence": 0.91,
            "ai_reason": "Knee-deep standing water blocking two-wheeler lane.",
            "status": "open",
            "needs_review": False,
            "review_reason": "",
            "lat": 12.9752,
            "lng": 77.6012,
            "address_hint": "KR Circle Underpass",
            "ward": "Ward 110",
            "report_count": 12,
            "age_hours": 4.0,
            "note": "Underpass completely flooded, traffic stuck",
            "note_en": "Underpass completely flooded, traffic stuck",
            "language": "en",
            "flags": [],
        },
        {
            "title": "Pothole: Deep crater near bus stop",
            "category": "pothole",
            "severity": 3,
            "danger": False,
            "confidence": 0.86,
            "ai_reason": "Large asphalt pothole on main carriageway.",
            "status": "needs_review",
            "needs_review": True,
            "review_reason": "Borderline distance (46 m) from an earlier ward report; officer check requested.",
            "lat": 12.9685,
            "lng": 77.5901,
            "address_hint": "Richmond Circle Bus Stop",
            "ward": "Ward 111",
            "report_count": 1,
            "age_hours": 2.0,
            "note": "Big pothole near bus stop",
            "note_en": "Big pothole near bus stop",
            "language": "en",
            "flags": [
                {
                    "code": "NO_EXIF",
                    "reason": "Uploaded photo has no camera EXIF metadata (soft signal).",
                }
            ],
        },
    ]

    created_tickets = 0
    for item in samples:
        created_at = now - timedelta(hours=item["age_hours"])
        sla_hours = compute_sla_hours(item["severity"], item["danger"])
        priority = compute_priority(
            item["danger"],
            item["severity"],
            item["report_count"],
            item["age_hours"],
        )
        ticket = Ticket(
            title=item["title"],
            category=item["category"],
            severity=item["severity"],
            danger=item["danger"],
            confidence=item["confidence"],
            ai_reason=item["ai_reason"],
            status=item["status"],
            needs_review=item["needs_review"],
            review_reason=item["review_reason"],
            lat=item["lat"],
            lng=item["lng"],
            address_hint=item["address_hint"],
            ward=item["ward"],
            report_count=item["report_count"],
            priority=priority,
            sla_hours=sla_hours,
            sla_deadline=created_at + timedelta(hours=sla_hours),
            created_at=created_at,
            updated_at=now,
        )
        session.add(ticket)
        session.commit()
        session.refresh(ticket)

        report = Report(
            ticket_id=ticket.id,
            note=item["note"],
            note_en=item["note_en"],
            language=item["language"],
            lat=item["lat"],
            lng=item["lng"],
            photo_url="",
            photo_hash="",
            photo_score=80 if item["flags"] else 100,
            fake_flags_json=json.dumps(item["flags"]),
            exif_json=json.dumps({}),
            category=item["category"],
            severity=item["severity"],
            danger=item["danger"],
            confidence=item["confidence"],
            ai_reason=item["ai_reason"],
            dedupe_decision="review" if item["needs_review"] else "new",
            dedupe_reasons_json=json.dumps(
                [item["review_reason"]] if item["review_reason"] else ["Seed starter ticket"]
            ),
            created_at=created_at,
        )
        session.add(report)
        session.commit()
        created_tickets += 1

    return {"status": "ok", "seeded_tickets": created_tickets}


if __name__ == "__main__":
    create_db_and_tables()
    with Session(engine) as db:
        result = reset_and_seed(db)
        print(result)
