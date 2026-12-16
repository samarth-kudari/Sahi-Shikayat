"""Database reset, starter seed data, and scenario loader with image-hash caching."""

import csv
import hashlib
import json
import uuid
from datetime import timedelta
from pathlib import Path
from typing import Optional

from sqlmodel import Session, delete, select

from backend.classifier import classify
from backend.models import Report, Ticket, create_db_and_tables, engine, ticket_to_dict, utcnow
from backend.pipeline import compute_priority, compute_sla_hours, process_report, refresh_ticket_priority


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


def _find_manifest(seed_dir: Path) -> Path:
    """Locate a JSON or CSV scenario manifest inside seed_dir."""
    preferred_json = ["scenario.json", "manifest.json", "reports.json", "seed.json"]
    for name in preferred_json:
        candidate = seed_dir / name
        if candidate.is_file():
            return candidate
    json_files = sorted(p for p in seed_dir.glob("*.json") if p.is_file())
    if json_files:
        return json_files[0]

    preferred_csv = ["scenario.csv", "manifest.csv", "reports.csv", "seed.csv"]
    for name in preferred_csv:
        candidate = seed_dir / name
        if candidate.is_file():
            return candidate
    csv_files = sorted(p for p in seed_dir.glob("*.csv") if p.is_file())
    if csv_files:
        return csv_files[0]

    raise FileNotFoundError(
        f"No seed manifest (.json or .csv) found inside '{seed_dir}'."
    )


def _expand_scenarios_block(scenarios: list[dict]) -> list[dict]:
    """Expand P3's nested seed/demo_scenarios.json blocks into flat report entries."""
    expanded: list[dict] = []
    # Small deterministic meter-scale offsets (~8-18 m) around cluster center.
    cluster_offsets = [
        (0.00001 * ((i % 5) - 2), 0.000015 * (((i // 5) % 5) - 2))
        for i in range(25)
    ]
    for sc in scenarios:
        if not isinstance(sc, dict):
            continue
        if isinstance(sc.get("reports"), list):
            for rep in sc["reports"]:
                if isinstance(rep, dict):
                    expanded.append(rep)
            continue

        if "center" in sc and isinstance(sc.get("photo_files"), list):
            center = sc["center"]
            base_lat = float(center["lat"])
            base_lng = float(center["lng"])
            photos = sc["photo_files"] or [""]
            notes = sc.get("sample_notes") or [sc.get("description") or "Flooded underpass"]
            count = int(sc.get("count", 25))
            for idx in range(count):
                dlat, dlng = cluster_offsets[idx % len(cluster_offsets)]
                expanded.append(
                    {
                        "photo": photos[idx % len(photos)],
                        "lat": round(base_lat + dlat, 6),
                        "lng": round(base_lng + dlng, 6),
                        "note": notes[idx % len(notes)],
                        "note_en": notes[idx % len(notes)],
                        "language": "en",
                        "ward": sc.get("ward", "Ward 110"),
                    }
                )
            continue

        if "first_location" in sc and "second_location" in sc:
            # Emit second_location (or both if needed) so photo reuse is tested against cluster.
            second = sc["second_location"]
            expanded.append(
                {
                    "photo": sc.get("photo_file") or sc.get("photo") or "",
                    "lat": float(second["lat"]),
                    "lng": float(second["lng"]),
                    "note": sc.get("note_en") or "Flooded street report (reused photo check)",
                    "note_en": sc.get("note_en") or "Flooded street report (reused photo check)",
                    "language": "en",
                    "ward": sc.get("ward", "Ward 111"),
                }
            )
            continue

        if "lat" in sc and "lng" in sc:
            expanded.append(sc)
    return expanded


def _read_manifest_entries(manifest_path: Path) -> list[dict]:
    """Load seed report entries from a JSON or CSV manifest (flat list or P3 scenarios)."""
    if manifest_path.suffix.lower() == ".csv":
        with manifest_path.open("r", encoding="utf-8-sig", newline="") as f:
            return list(csv.DictReader(f))

    raw = json.loads(manifest_path.read_text(encoding="utf-8"))
    if isinstance(raw, list):
        return raw
    if isinstance(raw, dict):
        if isinstance(raw.get("scenarios"), list):
            return _expand_scenarios_block(raw["scenarios"])
        for key in ("reports", "items", "entries", "scenario"):
            if isinstance(raw.get(key), list):
                return raw[key]
    raise ValueError(f"Manifest '{manifest_path.name}' must be a list or contain a 'reports' or 'scenarios' list.")


def _resolve_seed_image(seed_dir: Path, photo_ref: str) -> tuple[bytes, str]:
    """Read image bytes from seed_dir using relative path, stripped seed/ prefix, or basename."""
    if not photo_ref:
        return b"", ""
    cleaned = photo_ref.replace("\\", "/").lstrip("./")
    if cleaned.startswith("seed/"):
        cleaned = cleaned[len("seed/") :]
    candidate = seed_dir / cleaned
    if not candidate.is_file():
        candidate = seed_dir / Path(cleaned).name
    if not candidate.is_file():
        raise FileNotFoundError(f"Seed image file not found: {photo_ref}")
    return candidate.read_bytes(), candidate.name


def _load_classify_cache(cache_path: Path) -> dict:
    if not cache_path.is_file():
        return {}
    try:
        data = json.loads(cache_path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (json.JSONDecodeError, OSError):
        return {}


def _save_classify_cache(cache_path: Path, cache: dict) -> None:
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    cache_path.write_text(json.dumps(cache, indent=2), encoding="utf-8")


def load_seed_scenario(
    session: Session,
    *,
    seed_dir: Path = Path("seed"),
    uploads_dir: Path = Path("uploads"),
    cache_path: Optional[Path] = None,
    use_cache: bool = True,
    reset: bool = True,
) -> dict:
    """Run every report in seed/ through the real triage pipeline, caching classify() by image hash."""
    if not seed_dir.exists() or not seed_dir.is_dir():
        raise FileNotFoundError(
            f"Seed folder '{seed_dir}' does not exist yet. Place seed images and manifest in '{seed_dir}/'."
        )

    manifest_path = _find_manifest(seed_dir)
    entries = _read_manifest_entries(manifest_path)
    if not entries:
        raise ValueError(f"Seed manifest '{manifest_path.name}' has no report entries.")

    if reset:
        session.exec(delete(Report))
        session.exec(delete(Ticket))
        session.commit()

    uploads_dir.mkdir(parents=True, exist_ok=True)
    resolved_cache_path = cache_path or (uploads_dir / ".seed_classify_cache.json")
    cache = _load_classify_cache(resolved_cache_path) if use_cache else {}
    cache_hits = 0

    def cached_classify(image_bytes: bytes, note_en: str) -> dict:
        nonlocal cache_hits
        img_key = (
            hashlib.sha256(image_bytes).hexdigest()
            if image_bytes
            else f"empty:{hashlib.sha256(note_en.encode('utf-8')).hexdigest()}"
        )
        if use_cache and img_key in cache and not cache[img_key].get("is_placeholder"):
            cache_hits += 1
            return cache[img_key]

        result = classify(image_bytes, note_en)
        # Never persist placeholder stub outputs into the classification cache.
        if use_cache and isinstance(result, dict) and not result.get("is_placeholder"):
            cache[img_key] = result
            _save_classify_cache(resolved_cache_path, cache)
        return result

    processed_reports = 0
    for idx, entry in enumerate(entries):
        if "lat" not in entry or "lng" not in entry:
            raise ValueError(f"Seed entry #{idx} is missing required 'lat'/'lng' coordinates.")

        photo_ref = str(
            entry.get("photo")
            or entry.get("photo_file")
            or entry.get("image")
            or entry.get("file")
            or entry.get("filename")
            or ""
        ).strip()
        image_bytes, orig_name = _resolve_seed_image(seed_dir, photo_ref)
        photo_url = ""
        if image_bytes:
            suffix = Path(orig_name).suffix or ".jpg"
            saved_name = f"seed_{uuid.uuid4().hex[:12]}{suffix}"
            (uploads_dir / saved_name).write_bytes(image_bytes)
            photo_url = f"/uploads/{saved_name}"

        note = str(entry.get("note") or entry.get("text") or "")
        note_en = str(entry.get("note_en") or note)
        process_report(
            session,
            image_bytes=image_bytes,
            photo_url=photo_url,
            note=note,
            note_en=note_en,
            language=str(entry.get("language") or "en"),
            lat=float(entry["lat"]),
            lng=float(entry["lng"]),
            ward=str(entry.get("ward") or ""),
            address_hint=str(entry.get("address_hint") or entry.get("location") or ""),
            classifier_fn=cached_classify,
        )
        processed_reports += 1

    tickets = session.exec(select(Ticket)).all()
    now = utcnow()
    for t in tickets:
        refresh_ticket_priority(t, now=now)
    tickets.sort(key=lambda t: t.priority, reverse=True)

    return {
        "status": "ok",
        "manifest": manifest_path.name,
        "reports_processed": processed_reports,
        "tickets_count": len(tickets),
        "cache_hits": cache_hits,
        "tickets": [ticket_to_dict(t) for t in tickets],
    }


if __name__ == "__main__":
    create_db_and_tables()
    with Session(engine) as db:
        result = reset_and_seed(db)
        print(result)
