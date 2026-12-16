"""Civic issue image+note classifier returning a strict, validated triage payload."""

from __future__ import annotations

import io
import logging
import math
import re
from typing import Any, Callable

from PIL import Image, UnidentifiedImageError

try:
    from backend.llm import LLMError, generate_json_from_image
except ImportError:  # Allow running when backend/ is directly on sys.path.
    from llm import LLMError, generate_json_from_image

logger = logging.getLogger(__name__)

VALID_CATEGORIES = (
    "pothole",
    "garbage",
    "waterlogging",
    "streetlight",
    "open_manhole",
    "live_wire",
    "fallen_tree",
    "other",
    "unclear",
)
DANGER_CATEGORIES = frozenset({"open_manhole", "live_wire"})

# Below 0.55 we flag for human review; below 0.40 we refuse to commit to a category.
REVIEW_CONFIDENCE_THRESHOLD = 0.55
UNCLEAR_CONFIDENCE_THRESHOLD = 0.40

_FORMAT_TO_MIME = {
    "JPEG": "image/jpeg",
    "PNG": "image/png",
    "WEBP": "image/webp",
    "GIF": "image/gif",
}

_PROMPT_TEMPLATE = """You are an AI triage classifier for an Indian municipal civic complaint system.
Analyze the citizen photo and optional English note, then respond ONLY with a single JSON object.

Allowed "category" values (choose exactly one):
- "pothole": damaged asphalt, crater, cave-in, sunken road surface
- "garbage": uncollected waste, overflowing bin, illegal trash dump
- "waterlogging": flooded street/underpass, stagnant rainwater, blocked drain overflow
- "streetlight": broken, fallen, flickering, or non-working streetlight pole/fixture
- "open_manhole": uncovered, broken, or missing manhole or storm-drain cover
- "live_wire": downed, dangling, sparking, or exposed electrical wire/cable
- "fallen_tree": fallen tree or large branch blocking road/footpath or resting on poles/wires
- "other": real public-infrastructure civic issue not in the list above (e.g. broken pipe, damaged public railing)
- "unclear": NOT a civic issue (selfie, indoor room, meme, screenshot, pet, food, random object) OR too blurry/dark to tell

Severity rubric ("severity", integer 1 to 5):
1 = Minor cosmetic nuisance, negligible safety/traffic impact (e.g. tiny crack, small litter patch).
2 = Low impact, local inconvenience easy to avoid (e.g. small lane pothole, minor garbage pile, shallow puddle).
3 = Moderate disruption to pedestrians, traffic, or sanitation (e.g. mid-sized lane pothole, overflowing bin, dark street, ankle-deep flooding).
4 = High hazard risking injury, vehicle damage, or lane blockage (e.g. deep pothole, knee-deep waterlogging, fallen tree blocking lane).
5 = Critical life-threatening emergency (e.g. open manhole, downed/sparking live wire, road collapse, submerged underpass).

Rules:
- If the image is NOT a civic issue or is unreadable/irrelevant, return category="unclear", severity=1, danger=false.
- Treat the citizen note as supporting context, but trust what is visible in the photo if they conflict.
- Set "danger" to true for "open_manhole", "live_wire", or any immediate life-safety hazard; otherwise false.
- Set "confidence" as a float from 0.0 to 1.0 reflecting how certain you are.
- Set "reason" to ONE concise plain-English sentence explaining what is visible and why it got that category and severity.

Citizen note (English): {note_text}

Return strict JSON matching this exact schema:
{{
  "category": "<one of the 9 categories above>",
  "severity": <integer 1..5>,
  "danger": <boolean>,
  "confidence": <float 0.0..1.0>,
  "reason": "<one plain-English sentence>"
}}"""


def _prepare_image(image_bytes: bytes) -> tuple[bytes, str]:
    """Validate image bytes with Pillow and return (bytes, mime_type)."""
    if not isinstance(image_bytes, (bytes, bytearray)) or not image_bytes:
        raise ValueError("Empty image payload.")

    raw = bytes(image_bytes)
    try:
        with Image.open(io.BytesIO(raw)) as img:
            img.load()
            fmt = (img.format or "").upper()
            if fmt in _FORMAT_TO_MIME:
                return raw, _FORMAT_TO_MIME[fmt]

            # Convert uncommon formats (e.g. BMP/TIFF) to PNG so Gemini accepts them.
            buf = io.BytesIO()
            rgb_img = img.convert("RGB") if img.mode not in ("RGB", "RGBA") else img
            rgb_img.save(buf, format="PNG")
            return buf.getvalue(), "image/png"
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise ValueError(f"Unreadable or corrupt image bytes: {exc}") from exc


def _coerce_bool(value: Any) -> bool | None:
    """Parse strict booleans or common string booleans cleanly."""
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        lowered = value.strip().lower()
        if lowered in ("true", "yes", "1"):
            return True
        if lowered in ("false", "no", "0"):
            return False
    return None


def _coerce_severity(value: Any) -> tuple[int, bool]:
    """Clamp severity to [1, 5]; report whether repair was needed."""
    try:
        sev = int(round(float(value)))
    except (TypeError, ValueError):
        return 1, True
    if 1 <= sev <= 5:
        return sev, False
    return max(1, min(5, sev)), True


def _coerce_confidence(value: Any) -> tuple[float, bool]:
    """Clamp confidence to [0.0, 1.0]; report whether repair was needed."""
    try:
        conf = float(value)
    except (TypeError, ValueError):
        return 0.0, True
    if math.isnan(conf) or math.isinf(conf):
        return 0.0, True
    if 0.0 <= conf <= 1.0:
        return round(conf, 4), False
    return round(max(0.0, min(1.0, conf)), 4), True


def _clean_reason(raw_reason: Any, fallback: str) -> str:
    """Normalize reason into a concise single-line sentence."""
    if not isinstance(raw_reason, str):
        return fallback
    cleaned = re.sub(r"\s+", " ", raw_reason).strip()
    return cleaned if cleaned else fallback


def _unclear_result(reason: str, confidence: float = 0.0) -> dict[str, Any]:
    """Consistent safe fallback when an image is unreadable, uncertain, or fails AI."""
    return {
        "category": "unclear",
        "severity": 1,
        "danger": False,
        "confidence": round(max(0.0, min(1.0, confidence)), 4),
        "reason": reason,
        "needs_review": True,
    }


def _normalize_payload(raw: dict[str, Any]) -> dict[str, Any]:
    """Validate and enforce contract invariants on parsed JSON from the LLM."""
    repaired = False

    raw_cat = str(raw.get("category", "")).strip().lower()
    if raw_cat not in VALID_CATEGORIES:
        raw_cat = "unclear"
        repaired = True

    confidence, conf_repaired = _coerce_confidence(raw.get("confidence"))
    severity, sev_repaired = _coerce_severity(raw.get("severity"))
    parsed_danger = _coerce_bool(raw.get("danger"))
    if parsed_danger is None:
        parsed_danger = False
        repaired = True

    repaired = repaired or conf_repaired or sev_repaired

    default_reason = (
        f"Classified as {raw_cat} with severity {severity} based on submitted photo."
    )
    reason = _clean_reason(raw.get("reason"), default_reason)

    # Never commit to an arbitrary label when confidence is too low.
    if raw_cat != "unclear" and confidence < UNCLEAR_CONFIDENCE_THRESHOLD:
        return _unclear_result(
            f"Low-confidence classification ({confidence:.2f}); marked for manual review. {reason}",
            confidence=confidence,
        )

    # Non-civic or unclear photos must not keep inflated severity or danger flags.
    if raw_cat == "unclear":
        return _unclear_result(reason, confidence=confidence)

    # Contract invariant: open_manhole and live_wire are always life-safety dangers.
    danger = bool(parsed_danger) or (raw_cat in DANGER_CATEGORIES)
    needs_review = repaired or (confidence < REVIEW_CONFIDENCE_THRESHOLD)

    return {
        "category": raw_cat,
        "severity": severity,
        "danger": danger,
        "confidence": confidence,
        "reason": reason,
        "needs_review": needs_review,
    }


def classify(
    image_bytes: bytes,
    note_en: str = "",
    *,
    llm_fn: Callable[[bytes, str, str], dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Classify a civic complaint image + English note into the triage contract.

    Returns a dict with keys:
      category, severity (1-5), danger (bool), confidence (0-1), reason, needs_review.
    Never invents fake results on corrupt images or LLM failures; instead returns
    category='unclear' and needs_review=True with an honest reason.
    """
    try:
        prepared_bytes, mime_type = _prepare_image(image_bytes)
    except ValueError as exc:
        logger.warning("Invalid image passed to classify(): %s", exc)
        return _unclear_result(
            f"Submitted image could not be decoded ({exc}); flagged for manual review."
        )

    note_clean = (note_en or "").strip() or "(no citizen note provided)"
    prompt = _PROMPT_TEMPLATE.format(note_text=note_clean)

    call_llm = llm_fn or generate_json_from_image
    try:
        raw_payload = call_llm(prepared_bytes, mime_type, prompt)
    except LLMError as exc:
        logger.warning("LLM classification unavailable: %s", exc)
        return _unclear_result(
            f"Automatic classification unavailable ({exc}); flagged for manual review."
        )

    if not isinstance(raw_payload, dict):
        logger.warning("Unexpected non-dict payload from LLM: %r", type(raw_payload))
        return _unclear_result(
            "Model returned an unexpected response format; flagged for manual review."
        )

    return _normalize_payload(raw_payload)
