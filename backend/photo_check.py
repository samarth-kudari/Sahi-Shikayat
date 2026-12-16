"""P3 Fake-Photo Defence: perceptual hash reuse + EXIF metadata checks.

All flags are soft signals with plain-English reasons (never silent rejection)
so officers can review suspicious uploads in context.
"""

from __future__ import annotations

import io
import json
import math
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

import exifread
import imagehash
from PIL import Image, UnidentifiedImageError

PHASH_MAX_DISTANCE = 8
GPS_MISMATCH_THRESHOLD_M = 200.0
PROOF_OF_FIX_MAX_DISTANCE_M = 30.0
OLD_PHOTO_MAX_AGE = timedelta(hours=24)
EARTH_RADIUS_M = 6_371_000.0

PROOF_OF_FIX_PROMPT = (
    "You are verifying a civic issue repair closure. Compare the BEFORE photo (first) and "
    "AFTER photo (second). Confirm whether the AFTER photo shows the SAME physical street/location "
    "as the BEFORE photo. "
    'Respond strictly as JSON: {"same_location": true or false, "reason": "one concise sentence"}.'
)

# Substrings in EXIF Software tags that indicate editing, AI generation, or messenger re-encoding.
EDITED_SOFTWARE_KEYWORDS = (
    "photoshop",
    "gimp",
    "lightroom",
    "snapseed",
    "picsart",
    "canva",
    "illustrator",
    "pixelmator",
    "affinity",
    "facetune",
    "remini",
    "whatsapp",
    "telegram",
    "screenshot",
    "midjourney",
    "stable diffusion",
    "dall-e",
    "paint.net",
)

FLAG_PENALTIES = {
    "PHOTO_REUSED": 50,
    "GPS_MISMATCH": 30,
    "EDITED_SOFTWARE": 20,
    "OLD_PHOTO": 20,
    "NO_EXIF": 15,
}


def _current_local_time() -> datetime:
    """Return naive local datetime matching standard camera EXIF wall-clock timestamps."""
    return datetime.now()


def _haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Great-circle distance in meters between two WGS84 coordinates."""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lng2 - lng1)

    a = math.sin(dphi / 2.0) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2.0) ** 2
    return 2.0 * EARTH_RADIUS_M * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))


def _ratio_to_float(ratio: Any) -> float | None:
    """Convert an exifread Ratio object safely to float without dividing by zero."""
    num = getattr(ratio, "num", None)
    den = getattr(ratio, "den", None)
    if num is None or den is None or den == 0:
        return None
    return float(num) / float(den)


def _extract_gps(tags: dict[str, Any]) -> tuple[float, float] | None:
    """Parse EXIF GPS latitude/longitude DMS tags into signed decimal degrees."""
    lat_tag = tags.get("GPS GPSLatitude")
    lat_ref = tags.get("GPS GPSLatitudeRef")
    lng_tag = tags.get("GPS GPSLongitude")
    lng_ref = tags.get("GPS GPSLongitudeRef")

    if not (lat_tag and lat_ref and lng_tag and lng_ref):
        return None

    lat_vals = getattr(lat_tag, "values", None) or []
    lng_vals = getattr(lng_tag, "values", None) or []
    if len(lat_vals) < 3 or len(lng_vals) < 3:
        return None

    lat_parts = [_ratio_to_float(v) for v in lat_vals[:3]]
    lng_parts = [_ratio_to_float(v) for v in lng_vals[:3]]
    if any(p is None for p in lat_parts + lng_parts):
        return None

    lat = lat_parts[0] + lat_parts[1] / 60.0 + lat_parts[2] / 3600.0  # type: ignore[operator]
    lng = lng_parts[0] + lng_parts[1] / 60.0 + lng_parts[2] / 3600.0  # type: ignore[operator]

    if str(lat_ref).strip().upper().startswith("S"):
        lat = -lat
    if str(lng_ref).strip().upper().startswith("W"):
        lng = -lng

    if not (-90.0 <= lat <= 90.0 and -180.0 <= lng <= 180.0):
        return None
    return (round(lat, 6), round(lng, 6))


def _parse_exif_datetime(tags: dict[str, Any]) -> tuple[datetime | None, str | None]:
    """Extract capture timestamp from standard EXIF date tags."""
    for key in ("EXIF DateTimeOriginal", "EXIF DateTimeDigitized", "Image DateTime"):
        tag = tags.get(key)
        if tag is None:
            continue
        raw = str(tag).strip()
        try:
            parsed = datetime.strptime(raw, "%Y:%m:%d %H:%M:%S")
            return parsed, raw
        except ValueError:
            continue
    return None, None


def _parse_offset_tz(tags: dict[str, Any]) -> timezone | None:
    """Parse EXIF OffsetTimeOriginal (e.g. '+05:30') when present."""
    raw = str(tags.get("EXIF OffsetTimeOriginal") or "").strip()
    if len(raw) != 6 or raw[0] not in ("+", "-") or raw[3] != ":":
        return None
    try:
        sign = 1 if raw[0] == "+" else -1
        hours = int(raw[1:3])
        minutes = int(raw[4:6])
        return timezone(sign * timedelta(hours=hours, minutes=minutes))
    except ValueError:
        return None


def _check_reused_phash(phash_obj: imagehash.ImageHash, known_hashes: list[str] | None) -> int | None:
    """Return smallest Hamming distance <= PHASH_MAX_DISTANCE, or None if unique."""
    min_distance: int | None = None
    for known in known_hashes or []:
        if not isinstance(known, str) or not known.strip():
            continue
        try:
            other = imagehash.hex_to_hash(known.strip())
            distance = int(phash_obj - other)
        except (ValueError, TypeError):
            continue
        if distance <= PHASH_MAX_DISTANCE:
            if min_distance is None or distance < min_distance:
                min_distance = distance
    return min_distance


def _build_exif_summary(tags: dict[str, Any]) -> tuple[dict[str, Any], tuple[float, float] | None, datetime | None, str]:
    """Extract structured EXIF summary, GPS pair, capture datetime, and software string."""
    make = str(tags.get("Image Make") or "").strip()
    model = str(tags.get("Image Model") or "").strip()
    camera = " ".join(part for part in (make, model) if part)

    software = str(
        tags.get("Image Software") or tags.get("Image ProcessingSoftware") or ""
    ).strip()
    gps = _extract_gps(tags)
    captured_dt, captured_raw = _parse_exif_datetime(tags)

    summary = {
        "camera": camera or None,
        "timestamp": captured_raw,
        "gps": {"lat": gps[0], "lng": gps[1]} if gps is not None else None,
        "software": software or None,
    }
    return summary, gps, captured_dt, software


def check_photo(
    image_bytes: bytes,
    claimed_lat: float,
    claimed_lng: float,
    known_hashes: list[str] | None = None,
) -> dict:
    """Inspect uploaded image metadata, GPS consistency, and perceptual hash reuse.

    Returns:
        {
            "flags": [{"code": str, "reason": str}, ...],
            "score": int (0..100),
            "exif": dict,
            "phash": str,
        }
    """
    if not image_bytes:
        return {
            "flags": [{"code": "NO_EXIF", "reason": "No image bytes were provided."}],
            "score": 0,
            "exif": {},
            "phash": "",
        }

    try:
        with Image.open(io.BytesIO(image_bytes)) as img:
            phash_obj = imagehash.phash(img.convert("RGB"))
            phash_str = str(phash_obj)
    except (UnidentifiedImageError, OSError, ValueError):
        return {
            "flags": [{"code": "NO_EXIF", "reason": "Image bytes could not be decoded."}],
            "score": 0,
            "exif": {},
            "phash": "",
        }

    flags: list[dict[str, str]] = []

    # 1. Perceptual hash check against previously stored report hashes.
    reused_distance = _check_reused_phash(phash_obj, known_hashes)
    if reused_distance is not None:
        flags.append(
            {
                "code": "PHOTO_REUSED",
                "reason": (
                    f"Photo visually matches an earlier report "
                    f"(pHash Hamming distance {reused_distance} <= {PHASH_MAX_DISTANCE})."
                ),
            }
        )

    # 2. EXIF inspection (soft signals only; stripped EXIF does not block submission).
    try:
        tags = exifread.process_file(io.BytesIO(image_bytes), details=False)
    except Exception:
        tags = {}

    if not tags:
        flags.append(
            {
                "code": "NO_EXIF",
                "reason": (
                    "Image has no EXIF camera metadata "
                    "(common in screenshots or messaging-app forwards)."
                ),
            }
        )
        exif_summary: dict[str, Any] = {}
    else:
        exif_summary, gps, captured_dt, software = _build_exif_summary(tags)

        if gps is not None:
            distance_m = _haversine_m(claimed_lat, claimed_lng, gps[0], gps[1])
            exif_summary["gps_distance_m"] = round(distance_m, 1)
            if distance_m > GPS_MISMATCH_THRESHOLD_M:
                flags.append(
                    {
                        "code": "GPS_MISMATCH",
                        "reason": (
                            f"Photo EXIF GPS is {round(distance_m)} m away from claimed location "
                            f"(limit {int(GPS_MISMATCH_THRESHOLD_M)} m)."
                        ),
                    }
                )

        if captured_dt is not None:
            offset_tz = _parse_offset_tz(tags)
            if offset_tz is not None:
                now_dt = datetime.now(offset_tz)
                photo_dt = captured_dt.replace(tzinfo=offset_tz)
            else:
                now_dt = _current_local_time()
                photo_dt = captured_dt

            age = now_dt - photo_dt
            if age > OLD_PHOTO_MAX_AGE:
                age_hours = int(age.total_seconds() // 3600)
                flags.append(
                    {
                        "code": "OLD_PHOTO",
                        "reason": (
                            f"Photo EXIF timestamp is {age_hours} hours old "
                            f"(older than 24 hours)."
                        ),
                    }
                )

        if software:
            lowered = software.lower()
            if any(keyword in lowered for keyword in EDITED_SOFTWARE_KEYWORDS):
                flags.append(
                    {
                        "code": "EDITED_SOFTWARE",
                        "reason": f"Image EXIF lists editing/re-encoding software: '{software}'.",
                    }
                )

    score = 100 - sum(FLAG_PENALTIES.get(flag["code"], 10) for flag in flags)
    score = max(0, min(100, score))

    return {
        "flags": flags,
        "score": score,
        "exif": exif_summary,
        "phash": phash_str,
    }


def _parse_proof_judge(raw: Any) -> tuple[bool, str] | None:
    """Parse JSON or dict verdict from vision judge for proof-of-fix verification."""
    parsed = raw
    if isinstance(raw, str):
        cleaned = raw.strip()
        if cleaned.startswith("```"):
            lines = [ln for ln in cleaned.splitlines() if not ln.strip().startswith("```")]
            cleaned = "\n".join(lines).strip()
        try:
            parsed = json.loads(cleaned)
        except json.JSONDecodeError:
            return None

    if not isinstance(parsed, dict):
        return None

    for key in ("same_location", "same_issue", "matches_location"):
        if key in parsed and isinstance(parsed[key], bool):
            reason = str(parsed.get("reason") or "").strip() or "Vision judge evaluated both photos."
            return parsed[key], reason
    return None


def _call_proof_vision_judge(before_bytes: bytes, after_bytes: bytes) -> tuple[bool, str] | None:
    """Call P2's backend/llm.py vision helper when available."""
    try:
        from backend import llm as llm_module  # type: ignore[import-not-found]
    except ImportError:
        return None

    for fn_name in (
        "judge_same_location",
        "judge_same_issue",
        "compare_issue_photos",
        "call_vision_json",
    ):
        fn = getattr(llm_module, fn_name, None)
        if callable(fn):
            return _parse_proof_judge(fn(before_bytes, after_bytes, PROOF_OF_FIX_PROMPT))
    return None


def verify_proof_of_fix(
    after_image_bytes: bytes,
    original_lat: float,
    original_lng: float,
    original_image_bytes: bytes = b"",
    *,
    judge_fn: Callable[[bytes, bytes, str], Any] | None = None,
) -> dict[str, Any]:
    """Stretch check for ticket closure: require after-photo within 30 m and visual match.

    Returns:
        {
            "accepted": bool,
            "status": "accepted" | "needs_review",
            "distance_m": float | None,
            "visual_match": bool,
            "reason": str,
        }
    """
    if not after_image_bytes:
        return {
            "accepted": False,
            "status": "needs_review",
            "distance_m": None,
            "visual_match": False,
            "reason": "No after-photo bytes provided; routed to needs_review.",
        }

    try:
        with Image.open(io.BytesIO(after_image_bytes)) as img:
            img.verify()
    except (UnidentifiedImageError, OSError, ValueError):
        return {
            "accepted": False,
            "status": "needs_review",
            "distance_m": None,
            "visual_match": False,
            "reason": "After photo could not be decoded; routed to needs_review.",
        }

    try:
        tags = exifread.process_file(io.BytesIO(after_image_bytes), details=False)
    except Exception:
        tags = {}

    gps = _extract_gps(tags) if tags else None
    if gps is None:
        return {
            "accepted": False,
            "status": "needs_review",
            "distance_m": None,
            "visual_match": False,
            "reason": (
                "After photo lacks EXIF GPS metadata to verify 30 m proximity; "
                "routed to needs_review."
            ),
        }

    distance_m = round(_haversine_m(original_lat, original_lng, gps[0], gps[1]), 1)
    if distance_m > PROOF_OF_FIX_MAX_DISTANCE_M:
        return {
            "accepted": False,
            "status": "needs_review",
            "distance_m": distance_m,
            "visual_match": False,
            "reason": (
                f"After photo GPS is {round(distance_m)} m from original issue "
                f"(must be within {int(PROOF_OF_FIX_MAX_DISTANCE_M)} m); routed to needs_review."
            ),
        }

    if not original_image_bytes:
        return {
            "accepted": False,
            "status": "needs_review",
            "distance_m": distance_m,
            "visual_match": False,
            "reason": "Original photo missing for visual location comparison; routed to needs_review.",
        }

    try:
        raw = (
            judge_fn(original_image_bytes, after_image_bytes, PROOF_OF_FIX_PROMPT)
            if judge_fn is not None
            else _call_proof_vision_judge(original_image_bytes, after_image_bytes)
        )
        verdict = _parse_proof_judge(raw)
    except Exception as exc:
        return {
            "accepted": False,
            "status": "needs_review",
            "distance_m": distance_m,
            "visual_match": False,
            "reason": (
                f"After photo is within {round(distance_m)} m, but visual judge failed "
                f"({type(exc).__name__}); routed to needs_review."
            ),
        }

    if verdict is None:
        return {
            "accepted": False,
            "status": "needs_review",
            "distance_m": distance_m,
            "visual_match": False,
            "reason": (
                f"After photo is within {round(distance_m)} m, but visual location judge "
                f"(llm.py) is unavailable; routed to needs_review."
            ),
        }

    same_location, judge_reason = verdict
    if not same_location:
        return {
            "accepted": False,
            "status": "needs_review",
            "distance_m": distance_m,
            "visual_match": False,
            "reason": f"Visual check could not confirm same location: {judge_reason}",
        }

    return {
        "accepted": True,
        "status": "accepted",
        "distance_m": distance_m,
        "visual_match": True,
        "reason": f"Proof of fix verified ({round(distance_m)} m from original): {judge_reason}",
    }
