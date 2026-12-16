"""Triage pipeline orchestration, EXIF extraction, SLA rules, and priority scoring."""

import io
import json
import math
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Callable, Optional

import exifread
import httpx
from dotenv import load_dotenv
from google import genai
from google.genai import errors as genai_errors
from google.genai import types as genai_types
from sqlmodel import Session, select

_BACKEND_DIR = Path(__file__).resolve().parent
load_dotenv(_BACKEND_DIR / ".env")
load_dotenv(_BACKEND_DIR.parent / ".env")

from backend.classifier import classify
from backend.dedupe import find_duplicate
from backend.models import (
    Report,
    Ticket,
    is_ticket_sla_breached,
    report_to_dict,
    ticket_to_dict,
    utcnow,
)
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
OPEN_STATUSES = {"open", "assigned", "in_progress", "needs_review"}
VALID_STATUSES = {"open", "assigned", "in_progress", "resolved", "needs_review", "rejected"}


def compute_sla_hours(severity: int, danger: bool) -> int:
    """Return SLA window in hours per SPEC.md (danger 4h; 4-5 24h; 2-3 72h; 1 7d)."""
    if danger:
        return 4
    if severity >= 4:
        return 24
    if severity >= 2:
        return 72
    return 168


def compute_sla_due(created_at: datetime, severity: int, danger: bool) -> tuple[int, datetime]:
    """Return (sla_hours, sla_due_datetime) from creation timestamp."""
    hours = compute_sla_hours(severity, danger)
    return hours, created_at + timedelta(hours=hours)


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


# Alias matching SPEC/prompt naming cleanly.
compute_priority_score = compute_priority


class TranscriptionError(Exception):
    """Explicit transcription error carrying HTTP status code and user-friendly message."""

    def __init__(self, status_code: int, message: str):
        super().__init__(message)
        self.status_code = status_code
        self.message = message


def _strip_json_fences(raw: str) -> str:
    text = (raw or "").strip()
    if text.startswith("```"):
        lines = text.splitlines()
        if lines and lines[0].startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip() == "```":
            lines = lines[:-1]
        text = "\n".join(lines).strip()
    return text


def get_required_llm_config() -> tuple[str, str]:
    """Read LLM_API_KEY and LLM_MODEL from environment, raising a clear error if missing."""
    api_key = os.getenv("LLM_API_KEY", "").strip()
    model_name = os.getenv("LLM_MODEL", "").strip()
    if not api_key:
        raise TranscriptionError(
            503,
            "Missing required environment variable LLM_API_KEY. Set it in backend/.env or type your note.",
        )
    if not model_name:
        raise TranscriptionError(
            503,
            "Missing required environment variable LLM_MODEL. Set it in backend/.env or type your note.",
        )
    return api_key, model_name


def _transcribe_with_groq(audio_bytes: bytes, mime_type: str) -> Optional[dict]:
    """Fallback verbatim transcription via Groq Whisper when GROQ_API_KEY and GROQ_WHISPER_MODEL are set."""
    groq_key = os.getenv("GROQ_API_KEY", "").strip()
    groq_model = os.getenv("GROQ_WHISPER_MODEL", "").strip()
    if not groq_key or not groq_model:
        return None

    ext = "wav" if mime_type == "audio/wav" else "webm"
    try:
        resp = httpx.post(
            "https://api.groq.com/openai/v1/audio/transcriptions",
            headers={"Authorization": f"Bearer {groq_key}"},
            data={"model": groq_model, "response_format": "verbose_json"},
            files={"file": (f"voice.{ext}", audio_bytes, mime_type)},
            timeout=25.0,
        )
    except Exception:
        return None

    if resp.status_code != 200:
        return None
    payload = resp.json()
    transcript = str(payload.get("text") or "").strip()
    if not transcript:
        return None
    return {
        "transcript": transcript,
        "language": str(payload.get("language") or "unknown").strip().lower(),
        "language_name": "",
        "model": groq_model,
    }


def transcribe_audio(audio_bytes: bytes, mime_type: str) -> dict:
    """Transcribe audio verbatim in its spoken language via Gemini (with optional Groq fallback)."""
    if not audio_bytes:
        raise TranscriptionError(400, "Uploaded audio file is empty.")

    api_key, model_name = get_required_llm_config()

    prompt = (
        "Transcribe this audio recording verbatim in the EXACT spoken language. "
        "Do NOT translate it into English or any other language; keep the original spoken words and script. "
        "Detect the spoken language as an ISO 639-1 code (e.g., en, hi, kn, ta, te, mr, bn). "
        'Return valid JSON only with keys: {"transcript": "...", "language": "...", "language_name": "..."}.'
    )

    try:
        client = genai.Client(
            api_key=api_key,
            http_options=genai_types.HttpOptions(timeout=25_000),
        )
        response = client.models.generate_content(
            model=model_name,
            contents=[
                prompt,
                genai_types.Part.from_bytes(data=audio_bytes, mime_type=mime_type),
            ],
            config=genai_types.GenerateContentConfig(
                response_mime_type="application/json",
                temperature=0.0,
            ),
        )
    except genai_errors.APIError as exc:
        fallback = _transcribe_with_groq(audio_bytes, mime_type)
        if fallback is not None:
            return fallback
        err_text = str(exc)
        if getattr(exc, "code", None) == 429 or "RESOURCE_EXHAUSTED" in err_text or "429" in err_text:
            raise TranscriptionError(
                429,
                "Voice transcription rate-limited by Gemini API (429). Please type your note instead.",
            ) from exc
        if getattr(exc, "code", None) in (408, 504):
            raise TranscriptionError(
                504,
                "Voice transcription timed out. Please type your note instead.",
            ) from exc
        raise TranscriptionError(
            502,
            f"Voice transcription failed ({err_text}). Please type your note instead.",
        ) from exc
    except TimeoutError as exc:
        fallback = _transcribe_with_groq(audio_bytes, mime_type)
        if fallback is not None:
            return fallback
        raise TranscriptionError(
            504,
            "Voice transcription timed out. Please type your note instead.",
        ) from exc
    except Exception as exc:
        fallback = _transcribe_with_groq(audio_bytes, mime_type)
        if fallback is not None:
            return fallback
        err_text = str(exc)
        if "429" in err_text or "RESOURCE_EXHAUSTED" in err_text:
            raise TranscriptionError(
                429,
                "Voice transcription rate-limited by Gemini API (429). Please type your note instead.",
            ) from exc
        raise TranscriptionError(
            502,
            f"Voice transcription failed ({err_text}). Please type your note instead.",
        ) from exc

    raw_text = _strip_json_fences(getattr(response, "text", "") or "")
    if not raw_text:
        raise TranscriptionError(
            502,
            "Gemini returned an empty transcription. Please type your note instead.",
        )

    try:
        parsed = json.loads(raw_text)
    except json.JSONDecodeError:
        return {
            "transcript": raw_text,
            "language": "unknown",
            "language_name": "Unknown",
            "model": model_name,
        }

    if not isinstance(parsed, dict):
        raise TranscriptionError(
            502,
            "Unexpected transcription format from Gemini. Please type your note instead.",
        )

    transcript = str(parsed.get("transcript") or "").strip()
    if not transcript:
        raise TranscriptionError(
            502,
            "No speech detected in audio. Please try again or type your note.",
        )

    return {
        "transcript": transcript,
        "language": str(parsed.get("language") or "unknown").strip().lower(),
        "language_name": str(parsed.get("language_name") or "").strip(),
        "model": model_name,
    }


def ticket_age_hours(created_at: datetime, now: Optional[datetime] = None) -> float:
    """Compute non-negative age in hours since ticket creation."""
    current = now or utcnow()
    if current.tzinfo is None:
        current = current.replace(tzinfo=timezone.utc)
    created = created_at if created_at.tzinfo is not None else created_at.replace(tzinfo=timezone.utc)
    return max(0.0, (current - created).total_seconds() / 3600.0)


def refresh_ticket_priority(ticket: Ticket, now: Optional[datetime] = None) -> float:
    """Update ticket.priority and ticket.sla_breached in-place from current time and counts."""
    current = now or utcnow()
    age = ticket_age_hours(ticket.created_at, now=current)
    ticket.priority = compute_priority_score(ticket.danger, ticket.severity, ticket.report_count, age)
    ticket.sla_breached = is_ticket_sla_breached(ticket, now=current)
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


def _dms_to_decimal(dms_tag, ref_tag) -> Optional[float]:
    """Convert EXIF DMS Ratio list + N/S/E/W reference to signed decimal degrees."""
    values = getattr(dms_tag, "values", None)
    if not values or len(values) < 3:
        return None
    try:
        parts = []
        for ratio in values[:3]:
            num = float(ratio.num)
            den = float(ratio.den)
            if den == 0:
                return None
            parts.append(num / den)
        decimal = parts[0] + parts[1] / 60.0 + parts[2] / 3600.0
    except (AttributeError, TypeError, ValueError, ZeroDivisionError):
        return None

    ref = str(ref_tag).strip().upper() if ref_tag is not None else ""
    if ref in {"S", "W"}:
        decimal = -abs(decimal)
    return round(decimal, 6)


def extract_exif_metadata(image_bytes: bytes) -> dict:
    """Extract GPS, capture datetime, and software tag from raw image bytes via exifread."""
    result = {
        "has_exif": False,
        "gps_lat": None,
        "gps_lng": None,
        "datetime": None,
        "software": None,
        "error": None,
    }
    if not image_bytes:
        return result

    try:
        tags = exifread.process_file(io.BytesIO(image_bytes), details=False)
    except Exception as exc:
        result["error"] = f"EXIF parse error: {exc}"
        return result

    if not tags:
        return result

    result["has_exif"] = True
    result["gps_lat"] = _dms_to_decimal(
        tags.get("GPS GPSLatitude"),
        tags.get("GPS GPSLatitudeRef"),
    )
    result["gps_lng"] = _dms_to_decimal(
        tags.get("GPS GPSLongitude"),
        tags.get("GPS GPSLongitudeRef"),
    )
    dt_tag = (
        tags.get("EXIF DateTimeOriginal")
        or tags.get("EXIF DateTimeDigitized")
        or tags.get("Image DateTime")
    )
    if dt_tag is not None:
        result["datetime"] = str(dt_tag).strip()

    software_tag = tags.get("Image Software")
    if software_tag is not None:
        result["software"] = str(software_tag).strip()

    return result


def _safe_int(value, default: int, low: int, high: int) -> int:
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return default
    return max(low, min(high, parsed))


def _safe_float(value, default: float, low: float, high: float) -> float:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(parsed):
        return default
    return max(low, min(high, parsed))


def _optional_finite_float(value) -> Optional[float]:
    if value is None:
        return None
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    return parsed if math.isfinite(parsed) else None


def _build_title(category: str, note_en: str) -> str:
    label = category.replace("_", " ").title()
    snippet = (note_en or "").strip()
    if snippet:
        short = snippet[:60] + ("..." if len(snippet) > 60 else "")
        return f"{label}: {short}"
    return f"{label} issue reported"


def _merge_exif(extracted: dict, check_exif: dict) -> dict:
    """Combine P1 exifread fields with any non-placeholder keys returned by check_photo."""
    merged = dict(extracted)
    for key, val in (check_exif or {}).items():
        if key.startswith("_") or key == "placeholder":
            continue
        if key not in merged or merged[key] is None:
            merged[key] = val
    return merged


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
    classifier_fn: Optional[Callable[[bytes, str], dict]] = None,
) -> dict:
    """Run EXIF extraction -> check_photo -> classify -> find_duplicate and persist Ticket + Report."""
    now = utcnow()
    effective_note_en = (note_en or note).strip()
    decision_reasons: list[str] = []
    pipeline_needs_review = False

    # 1. Extract EXIF metadata directly with exifread.
    extracted_exif = extract_exif_metadata(image_bytes)
    if not image_bytes:
        decision_reasons.append("No photo was uploaded with this report.")
    elif extracted_exif["error"]:
        decision_reasons.append(f"Could not read photo EXIF metadata ({extracted_exif['error']}).")
    elif extracted_exif["has_exif"]:
        exif_parts = []
        if extracted_exif["datetime"]:
            exif_parts.append(f"captured {extracted_exif['datetime']}")
        if extracted_exif["gps_lat"] is not None and extracted_exif["gps_lng"] is not None:
            exif_parts.append(
                f"GPS {extracted_exif['gps_lat']:.5f}, {extracted_exif['gps_lng']:.5f}"
            )
        if extracted_exif["software"]:
            exif_parts.append(f"software '{extracted_exif['software']}'")
        detail = ", ".join(exif_parts) if exif_parts else "basic tags present"
        decision_reasons.append(f"Photo EXIF extracted ({detail}).")
    else:
        decision_reasons.append("Photo has no EXIF metadata tags.")

    # 2. Fake-photo soft check against previously seen hashes (never silent rejection).
    known_hashes = [
        h
        for h in session.exec(select(Report.photo_hash).where(Report.photo_hash != "")).all()
        if h
    ]
    try:
        photo_result = check_photo(image_bytes, lat, lng, known_hashes)
    except Exception as exc:
        pipeline_needs_review = True
        photo_result = {
            "flags": [],
            "score": 50,
            "exif": {},
            "phash": "",
            "error": str(exc),
        }
        decision_reasons.append(
            f"Photo authenticity check failed ({exc}); flagged for officer review."
        )

    flags = normalize_flags(photo_result.get("flags"))
    photo_score = _safe_int(photo_result.get("score"), default=100, low=0, high=100)
    merged_exif = _merge_exif(extracted_exif, photo_result.get("exif") or {})
    photo_hash = str(photo_result.get("phash") or "")
    for flag in flags:
        msg = flag["reason"] or flag["code"]
        decision_reasons.append(f"Soft photo signal [{flag['code']}]: {msg}")

    # 3. AI classification with strict category & danger enforcement.
    active_classify = classifier_fn or classify
    try:
        cls_result = active_classify(image_bytes, effective_note_en)
    except Exception as exc:
        pipeline_needs_review = True
        cls_result = {
            "category": "unclear",
            "severity": 1,
            "danger": False,
            "confidence": 0.0,
            "reason": f"Classification unavailable ({exc}); routed to officer review.",
        }
        decision_reasons.append(cls_result["reason"])

    if not isinstance(cls_result, dict):
        pipeline_needs_review = True
        cls_result = {
            "category": "unclear",
            "severity": 1,
            "danger": False,
            "confidence": 0.0,
            "reason": "Classifier returned invalid payload; routed to officer review.",
        }
        decision_reasons.append(cls_result["reason"])

    category = str(cls_result.get("category", "unclear")).lower()
    if category not in CATEGORIES:
        category = "unclear"
    severity = _safe_int(cls_result.get("severity"), default=1, low=1, high=5)
    danger = bool(cls_result.get("danger", False)) or (category in DANGER_CATEGORIES)
    confidence = _safe_float(cls_result.get("confidence"), default=0.0, low=0.0, high=1.0)
    ai_reason = str(cls_result.get("reason", ""))
    if cls_result.get("note_en"):
        effective_note_en = str(cls_result["note_en"]).strip()
    if cls_result.get("language") and language == "en":
        language = str(cls_result["language"]).strip() or language
    if cls_result.get("needs_review"):
        pipeline_needs_review = True

    danger_label = ", DANGER-TO-LIFE" if danger else ""
    decision_reasons.append(
        f"Classified as '{category}' (severity {severity}/5{danger_label}, "
        f"confidence {confidence:.2f}): {ai_reason}"
    )

    # 4. Duplicate detection against currently open tickets.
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
            "primary_photo_url": t.primary_photo_url or "",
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
        "photo_url": photo_url,
        "image_bytes": image_bytes,
    }
    try:
        dedupe_result = find_duplicate(new_report_payload, open_tickets_payload)
    except Exception as exc:
        dedupe_result = {
            "decision": "review",
            "ticket_id": None,
            "distance_m": None,
            "similarity": 0.0,
            "reasons": [f"Duplicate check failed ({exc}); routed to officer review."],
        }

    if not isinstance(dedupe_result, dict):
        dedupe_result = {
            "decision": "review",
            "ticket_id": None,
            "distance_m": None,
            "similarity": 0.0,
            "reasons": ["Duplicate check returned invalid payload; routed to officer review."],
        }

    decision = str(dedupe_result.get("decision", "new")).lower()
    if decision not in {"merge", "new", "review"}:
        decision = "review"
    matched_ticket_id = dedupe_result.get("ticket_id")
    distance_m = _optional_finite_float(dedupe_result.get("distance_m"))
    similarity = _optional_finite_float(dedupe_result.get("similarity"))
    dedupe_reasons = [str(r) for r in (dedupe_result.get("reasons") or [])]

    # 5. Create or merge Ticket; borderline cases set needs_review=True, never silent.
    ticket: Optional[Ticket] = None
    if decision == "merge":
        if matched_ticket_id is None:
            decision = "review"
            dedupe_reasons.append("Merge requested without ticket_id; routed to officer review.")
        else:
            try:
                parsed_ticket_id = int(matched_ticket_id)
            except (TypeError, ValueError):
                parsed_ticket_id = None
            if parsed_ticket_id is None:
                decision = "review"
                dedupe_reasons.append(
                    f"Invalid matched ticket_id ({matched_ticket_id!r}); routed to officer review."
                )
            else:
                ticket = session.get(Ticket, parsed_ticket_id)
                if ticket is None:
                    decision = "review"
                    dedupe_reasons.append(
                        f"Matched ticket #{parsed_ticket_id} not found; routed to officer review."
                    )

    if ticket is not None and decision == "merge":
        ticket.report_count += 1
        if danger and not ticket.danger:
            ticket.danger = True
        if severity > ticket.severity:
            ticket.severity = severity
        new_sla_hours, new_sla_due = compute_sla_due(ticket.created_at, ticket.severity, ticket.danger)
        if new_sla_hours < ticket.sla_hours:
            ticket.sla_hours = new_sla_hours
            ticket.sla_deadline = new_sla_due
        if not ticket.primary_photo_url and photo_url:
            ticket.primary_photo_url = photo_url
        if pipeline_needs_review:
            ticket.needs_review = True
            ticket.status = "needs_review"
        ticket.updated_at = now
        refresh_ticket_priority(ticket, now=now)
        session.add(ticket)
        session.commit()
        session.refresh(ticket)

        dist_str = f"{distance_m:.1f} m" if distance_m is not None else "unknown distance"
        sim_str = f"{similarity:.2f}" if similarity is not None else "n/a"
        reason_detail = "; ".join(dedupe_reasons) if dedupe_reasons else "matched existing issue"
        decision_reasons.append(
            f"Merged into ticket #{ticket.id} ({dist_str}, similarity {sim_str}): "
            f"{reason_detail}. Report count is now {ticket.report_count}, "
            f"priority score {ticket.priority:.1f}."
        )
    else:
        needs_review = (decision == "review") or pipeline_needs_review
        review_parts = []
        if decision == "review":
            if matched_ticket_id is not None:
                review_parts.append(f"Possible duplicate of ticket #{matched_ticket_id}.")
            if dedupe_reasons:
                review_parts.append("; ".join(dedupe_reasons))
        if pipeline_needs_review:
            review_parts.append("Pipeline fallback triggered; manual verification needed.")
        review_reason = " ".join(review_parts).strip()

        sla_hours, sla_due = compute_sla_due(now, severity, danger)
        priority_score = compute_priority_score(danger, severity, report_count=1, age_hours=0.0)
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
            priority=priority_score,
            sla_hours=sla_hours,
            sla_deadline=sla_due,
            created_at=now,
            updated_at=now,
            primary_photo_url=photo_url or None,
        )
        session.add(ticket)
        session.commit()
        session.refresh(ticket)

        if needs_review:
            decision_reasons.append(
                f"Created ticket #{ticket.id} with needs_review=True "
                f"(SLA {sla_hours}h, priority {priority_score:.1f}): {review_reason}"
            )
        else:
            dedupe_note = "; ".join(dedupe_reasons) if dedupe_reasons else "no nearby duplicate found"
            decision_reasons.append(
                f"Created new open ticket #{ticket.id} ({dedupe_note}) with "
                f"SLA {sla_hours}h and priority score {priority_score:.1f}."
            )

    # 6. Persist the individual citizen Report linked to the Ticket.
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
        exif_json=json.dumps(merged_exif),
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
        "decision_reasons": decision_reasons,
        "exif": merged_exif,
        "photo_check": photo_result,
        "classification": cls_result,
        "dedupe": dedupe_result,
    }
