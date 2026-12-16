"""Civic issue image+note classifier with danger safety override, note translation, and SHA-256 cache."""

from __future__ import annotations

import hashlib
import io
import logging
import math
import re
import threading
from typing import Any, Callable

from PIL import Image, UnidentifiedImageError

try:
    from backend.llm import (
        LLMError,
        generate_json_from_image,
        generate_json_from_text,
    )
except ImportError:  # Allow running when backend/ is directly on sys.path.
    from llm import LLMError, generate_json_from_image, generate_json_from_text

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

# Contract confidence gate: below 0.60 always needs officer review; below 0.40 is unclear.
REVIEW_CONFIDENCE_THRESHOLD = 0.60
UNCLEAR_CONFIDENCE_THRESHOLD = 0.40

_FORMAT_TO_MIME = {
    "JPEG": "image/jpeg",
    "PNG": "image/png",
    "WEBP": "image/webp",
    "GIF": "image/gif",
}

# Process-wide SHA-256 cache for successful image vision classifications so repeated
# demo runs respond immediately without burning Gemini free-tier quota.
_CACHE_LOCK = threading.Lock()
_CLASSIFICATION_CACHE: dict[str, dict[str, Any]] = {}

# Deterministic danger keyword rules across English, Hindi, Hinglish, and Marathi.
# Why this layer exists: vision models can miss hazards in dark/blurry photos or miss
# regional slang, while missed open manholes or live wires risk electrocution or fatal falls.
_DANGER_KEYWORD_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    # English hazards (handle both adjective-noun and noun-state word orders)
    ("manhole", re.compile(r"\bmanholes?\b", re.IGNORECASE)),
    ("open drain cover", re.compile(r"\bopen\s+drain(?:\s+cover)?s?\b", re.IGNORECASE)),
    ("missing drain/manhole cover", re.compile(r"\b(?:missing|broken|uncovered)\s+(?:manhole|drain)(?:\s+cover)?s?\b|\b(?:manhole|drain)\s+(?:cover\s+(?:missing|broken|open|gone|removed)|without\s+(?:a\s+)?cover)\b", re.IGNORECASE)),
    ("naked/live wire", re.compile(r"\b(?:naked|bare|live|exposed|fallen|snapped|hanging)\s+(?:electric(?:al)?\s+)?wires?\b|\b(?:electric(?:al)?\s+)?wires?\s+(?:hanging|fallen|snapped|exposed|sparking)\b", re.IGNORECASE)),
    ("electric current", re.compile(r"\b(?:electric\s+shock|electrocution|current)\b", re.IGNORECASE)),
    ("sparking", re.compile(r"\b(?:spark(?:ing|s)?|short[\s-]?circuit)\b", re.IGNORECASE)),
    # Hinglish (Romanized Hindi / Marathi, both SVO and SOV word orders)
    ("khula manhole/gatar/nala", re.compile(r"\b(?:khul[aei]|ughad[aei]|bina\s+dhakkan)\s*(?:manhole|gatar|gutter|nala|naali|dhakkan|jhakan|zhakan)\b|\b(?:manhole|gatar|gutter|nala|naali)\s+(?:khul[aei]|ughad[aei])\b", re.IGNORECASE)),
    ("dhakkan missing/tuta", re.compile(r"\b(?:dhakkan|jhakan|zhakan)\s*(?:nahi|gayab|tuta|toota|tutlela|khul[aei])\b", re.IGNORECASE)),
    ("nangi/khuli taar", re.compile(r"\b(?:nang[aei]|khul[aei]|ughad[aei]|bijli\s+k[aei]|vijechi|tuta|toota|tutleli|gira|giri|latak)\s*(?:taar|tar|wire)\b|\b(?:taar|tar)\s+(?:tuta|toota|tuti|tutli|tutleli|gira|giri|latak|khul[aei]|nang[aei])\b", re.IGNORECASE)),
    ("karant/chingari", re.compile(r"\b(?:karant|chingari|thingi|jhatka)\b", re.IGNORECASE)),
    # Hindi (Devanagari, pre- and post-noun verbs/adjectives)
    ("मैनहोल/खुला गटर", re.compile(r"(?:मैनहोल|खुला\s*(?:गटर|नाला)|खुली\s*नाली|(?:गटर|नाला|नाली)\s*खुल[ाी]|बिना\s*ढक्कन|ढक्कन\s*(?:नहीं|टूटा|गायब|खुला))")),
    ("नंगा तार/करंट/चिंगारी", re.compile(r"(?:(?:नंगा|खुला|बिजली\s*का|टूटा|लटकता)\s*तार|तार\s*(?:टूटा|टूटी|गिरा|गिरी|लटक|खुला|नंगा)|करंट|चिंगारी|स्पार्किंग|शॉर्ट\s*सर्किट)")),
    # Marathi (Devanagari, pre- and post-noun verbs/adjectives)
    ("मॅनहोल/उघडी गटार", re.compile(r"(?:मॅनहोल|उघड[ेीं]\s*(?:मॅनहोल|गटार|नाली)|(?:मॅनहोल|गटार|नाली)\s*उघड[ेीं]|झाकण\s*(?:नाही|तुटले|पडले|उघडे))")),
    ("उघडी तार/ठिणगी", re.compile(r"(?:(?:उघड[ीया]|उघड्या|विजेची|तुटलेली|जिवंत)\s*तारा?|तारा?\s*(?:तुटली|तुटलेली|लटकत|पडली|उघडी)|ठिणगी|शॉक)")),
)

# Lightweight cues to skip extra Gemini translation calls on plain English notes while
# reliably catching Hindi/Marathi/Hinglish text written in Latin script.
_ROMAN_INDIC_HINTS = re.compile(
    r"\b(?:hai|hain|nahi|nahin|paani|pani|sadak|gaddha|khadda|kachra|kachara|bijli|"
    r"taar|tar|khula|khuli|gira|giri|tuta|toota|tuti|bhara|bhari|karant|naali|nala|"
    r"gatar|dhakkan|jhakan|zhakan|aahe|zhale|ughadi|ughade|vijechi|chingari|thingi|"
    r"yahan|yaha|wahan|waha|idhar|bahut|bada|toot|gaya|gayi|rahi|raha|raste|rasta|"
    r"pada|padi|padla|padli|khatarnak|kharab|tutla|tutli)\b",
    re.IGNORECASE,
)

_IMAGE_PROMPT_TEMPLATE = """You are an AI triage classifier for an Indian municipal civic complaint system.
Analyze the citizen photo and optional English note, then respond ONLY with a single JSON object.

Allowed "category" values (choose exactly one):
- "pothole": damaged asphalt, crater, cave-in, sunken road surface
- "garbage": uncollected waste, overflowing bin, illegal trash dump, dumped rubble
- "waterlogging": flooded street/underpass, stagnant rainwater, blocked drain overflow
- "streetlight": broken, fallen, flickering, or non-working streetlight pole/fixture
- "open_manhole": uncovered, broken, or missing manhole or storm-drain cover
- "live_wire": downed, dangling, sparking, or exposed electrical wire/cable
- "fallen_tree": fallen tree or large branch blocking road/footpath or resting on poles/wires
- "other": real public-infrastructure civic issue not in the list above (e.g. broken water pipe, damaged public railing, fallen signboard)
- "unclear": NOT a civic issue (selfie, indoor room, meme, screenshot, pet, food, random object) OR too blurry/dark to tell

Severity rubric ("severity", integer 1 to 5):
1 = Minor cosmetic nuisance, negligible safety/traffic impact (e.g. tiny crack, small litter patch).
2 = Low impact, local inconvenience easy to avoid (e.g. small lane pothole, minor garbage pile, shallow puddle).
3 = Moderate disruption to pedestrians, traffic, or sanitation (e.g. mid-sized lane pothole, overflowing bin, dark street, ankle-deep flooding).
4 = High hazard risking injury, vehicle damage, or lane blockage (e.g. deep pothole, knee-deep waterlogging, fallen tree blocking lane).
5 = Critical life-threatening emergency (e.g. open manhole, downed/sparking live wire, road collapse, submerged underpass).

Rules:
- If the image is NOT a civic issue or is unreadable/irrelevant, return category="unclear", severity=1, danger=false.
- Disambiguate open_manhole vs pothole: if a round/rectangular masonry, concrete, or iron rim opens into a vertical drain/sewer shaft without a cover, classify as "open_manhole", not "pothole".
- Disambiguate waterlogging vs pothole: choose "waterlogging" when standing water covers a street or underpass stretch; choose "pothole" for a localized road cavity even if wet.
- Co-occurring hazards: if a fallen tree or broken streetlight pole pulls down or touches electrical cables, prioritize "live_wire"; do not classify dark nighttime street/pole scenes as "unclear" if an unlit streetlight fits the scene/note.
- Treat the citizen note as supporting context, but verify against what is visible in the image.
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

_NOTE_TRANSLATION_PROMPT = """Detect the language of this citizen civic complaint note and translate it to clear English.
Preserve hazard words accurately (manhole, open drain cover, naked/live wire, electric current, sparking).
Return ONLY strict JSON:
{{
  "language": "<ISO 639-1 code like en, hi, mr, ta, te, bn, or hinglish>",
  "note_en": "<accurate English translation>"
}}

Citizen note: {note_text}"""


def clear_classification_cache() -> None:
    """Clear the in-memory SHA-256 classification cache (useful between test cases)."""
    with _CACHE_LOCK:
        _CLASSIFICATION_CACHE.clear()


def get_classification_cache_size() -> int:
    """Return number of cached image classifications currently held in memory."""
    with _CACHE_LOCK:
        return len(_CLASSIFICATION_CACHE)


def _needs_translation(text: str) -> bool:
    """Return True if text contains non-ASCII script or Romanized Hindi/Marathi words."""
    if any(ord(ch) > 127 for ch in text):
        return True
    return bool(_ROMAN_INDIC_HINTS.search(text))


def prepare_note(
    note: str,
    *,
    text_llm_fn: Callable[[str], dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Detect note language and translate non-English notes to English `note_en`.

    Always preserves the original citizen text in `note` so officers can audit raw
    reports while downstream triage and MiniLM deduplication operate on `note_en`.
    """
    original = (note or "").strip()
    if not original:
        return {
            "note": "",
            "note_en": "",
            "language": "unknown",
            "translated": False,
            "needs_review": False,
        }

    # Skip extra LLM calls for plain English ASCII text unless a custom fn is injected.
    if text_llm_fn is None and not _needs_translation(original):
        return {
            "note": original,
            "note_en": original,
            "language": "en",
            "translated": False,
            "needs_review": False,
        }

    call_text_llm = text_llm_fn or generate_json_from_text
    prompt = _NOTE_TRANSLATION_PROMPT.format(note_text=original)
    try:
        payload = call_text_llm(prompt)
    except LLMError as exc:
        # Never invent a translation if Gemini is unavailable; keep original text and flag review.
        logger.warning("Note translation unavailable: %s", exc)
        return {
            "note": original,
            "note_en": original,
            "language": "unknown",
            "translated": False,
            "needs_review": True,
        }

    if not isinstance(payload, dict):
        return {
            "note": original,
            "note_en": original,
            "language": "unknown",
            "translated": False,
            "needs_review": True,
        }

    lang = str(payload.get("language", "unknown")).strip().lower() or "unknown"
    translated_en = re.sub(r"\s+", " ", str(payload.get("note_en", ""))).strip()
    if not translated_en:
        translated_en = original

    return {
        "note": original,
        "note_en": translated_en,
        "language": lang,
        "translated": lang != "en",
        "needs_review": False,
    }


def _find_danger_matches(*texts: str) -> list[str]:
    """Return distinct hazard labels matched in any submitted note text."""
    combined = " ".join(t for t in texts if t)
    if not combined:
        return []
    matches: list[str] = []
    for label, pattern in _DANGER_KEYWORD_PATTERNS:
        if pattern.search(combined):
            matches.append(label)
    return matches


def apply_danger_override(
    result: dict[str, Any],
    *,
    note: str = "",
    note_en: str = "",
) -> dict[str, Any]:
    """Enforce life-safety danger=True and severity>=4 on top of base classification.

    Why this exists:
    - `open_manhole` and `live_wire` carry immediate risk of fatal falls or electrocution.
    - Citizen notes in English, Hindi, Hinglish, or Marathi may describe sparking wires or
      missing manhole covers even when a night/blurry photo makes the LLM hesitate.
    Forcing danger=True and severity>=4 guarantees the 4-hour SLA and +1000 priority jump.
    """
    updated = dict(result)
    category_danger = updated.get("category") in DANGER_CATEGORIES
    keyword_matches = _find_danger_matches(note, note_en)

    if not category_danger and not keyword_matches:
        return updated

    prev_danger = bool(updated.get("danger", False))
    prev_severity = int(updated.get("severity", 1))
    updated["danger"] = True
    updated["severity"] = max(prev_severity, 4)

    triggers: list[str] = []
    if category_danger:
        triggers.append(f"category={updated['category']}")
    if keyword_matches:
        triggers.append("note keywords: " + ", ".join(keyword_matches))

    escalated = (not prev_danger) or (updated["severity"] > prev_severity)
    if escalated:
        override_note = (
            f"Danger override enforced danger=True, severity={updated['severity']} "
            f"({'; '.join(triggers)})."
        )
        existing_reason = str(updated.get("reason", "")).strip()
        updated["reason"] = (
            f"{existing_reason} {override_note}".strip()
            if existing_reason
            else override_note
        )
    return updated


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

    # Very low confidence must not commit to an unreliable category.
    if raw_cat != "unclear" and confidence < UNCLEAR_CONFIDENCE_THRESHOLD:
        return _unclear_result(
            f"Low-confidence classification ({confidence:.2f} < {UNCLEAR_CONFIDENCE_THRESHOLD:.2f}); "
            f"marked for manual review. {reason}",
            confidence=confidence,
        )

    if raw_cat == "unclear":
        if "unclear" not in reason.lower() and "review" not in reason.lower():
            reason = f"{reason} Category is unclear; flagged for manual review."
        return _unclear_result(reason, confidence=confidence)

    # Confidence gate: anything below 0.60 or repaired requires officer verification.
    needs_review = repaired or (confidence < REVIEW_CONFIDENCE_THRESHOLD)
    if confidence < REVIEW_CONFIDENCE_THRESHOLD and "review" not in reason.lower():
        reason = (
            f"{reason} Flagged for manual review because confidence ({confidence:.2f}) "
            f"is below {REVIEW_CONFIDENCE_THRESHOLD:.2f}."
        )

    danger = bool(parsed_danger) or (raw_cat in DANGER_CATEGORIES)
    if raw_cat in DANGER_CATEGORIES:
        severity = max(severity, 4)

    return {
        "category": raw_cat,
        "severity": severity,
        "danger": danger,
        "confidence": confidence,
        "reason": reason,
        "needs_review": needs_review,
    }


def _finalize_result(
    base_result: dict[str, Any],
    *,
    note_info: dict[str, Any],
    cached: bool,
) -> dict[str, Any]:
    """Attach note metadata, propagate review flags, and apply danger safety override."""
    resolved_note = note_info["note"]
    resolved_note_en = note_info["note_en"]

    result = dict(base_result)
    result["cached"] = cached
    if note_info["needs_review"]:
        result["needs_review"] = True
        existing = str(result.get("reason", "")).strip()
        if "translation" not in existing.lower():
            result["reason"] = (
                f"{existing} Note translation unavailable; flagged for manual review."
            ).strip()

    result = apply_danger_override(
        result,
        note=resolved_note,
        note_en=resolved_note_en,
    )
    result["note"] = resolved_note
    result["note_en"] = resolved_note_en
    result["language"] = note_info["language"]
    return result


def classify(
    image_bytes: bytes,
    note_en: str = "",
    *,
    original_note: str | None = None,
    use_cache: bool = True,
    llm_fn: Callable[[bytes, str, str], dict[str, Any]] | None = None,
    text_llm_fn: Callable[[str], dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Classify a civic complaint image + note into the SPEC.md triage payload.

    Workflow:
      1. Detect note language and translate to English `note_en` while keeping original text.
      2. Check in-memory SHA-256 image cache (for valid bytes) to avoid burning API credits.
      3. On cache miss, validate image with Pillow and call Gemini JSON mode with retry/backoff.
      4. Enforce confidence < 0.60 / unclear -> needs_review=True (never invent results on error).
      5. Apply deterministic danger override layer on top (categories + EN/HI/Hinglish/MR notes).
    """
    # Step 1: Preserve original note and ensure we have an English note_en for triage.
    raw_input_note = original_note if original_note is not None else note_en
    if original_note is not None and (note_en or "").strip():
        orig_clean = original_note.strip()
        en_clean = note_en.strip()
        inferred_lang = (
            "en"
            if orig_clean == en_clean and not _needs_translation(orig_clean)
            else "unknown"
        )
        note_info = {
            "note": orig_clean,
            "note_en": en_clean,
            "language": inferred_lang,
            "translated": orig_clean != en_clean,
            "needs_review": False,
        }
    else:
        note_info = prepare_note(raw_input_note, text_llm_fn=text_llm_fn)

    # Step 2: Check SHA-256 cache before decoding or calling Gemini.
    image_hash = (
        hashlib.sha256(bytes(image_bytes)).hexdigest()
        if isinstance(image_bytes, (bytes, bytearray)) and image_bytes
        else ""
    )
    if use_cache and image_hash:
        with _CACHE_LOCK:
            cached_entry = _CLASSIFICATION_CACHE.get(image_hash)
        if cached_entry is not None:
            return _finalize_result(cached_entry, note_info=note_info, cached=True)

    # Step 3: Validate image bytes with Pillow before calling Gemini.
    try:
        prepared_bytes, mime_type = _prepare_image(image_bytes)
    except ValueError as exc:
        logger.warning("Invalid image passed to classify(): %s", exc)
        return _finalize_result(
            _unclear_result(
                f"Submitted image could not be decoded ({exc}); flagged for manual review."
            ),
            note_info=note_info,
            cached=False,
        )

    note_for_prompt = note_info["note_en"] or "(no citizen note provided)"
    prompt = _IMAGE_PROMPT_TEMPLATE.format(note_text=note_for_prompt)
    call_llm = llm_fn or generate_json_from_image

    # Step 4: Call LLM with explicit failure fallback; never cache or invent error outputs.
    try:
        raw_payload = call_llm(prepared_bytes, mime_type, prompt)
    except LLMError as exc:
        logger.warning("LLM classification unavailable: %s", exc)
        return _finalize_result(
            _unclear_result(
                f"Automatic classification unavailable ({exc}); flagged for manual review without guessing."
            ),
            note_info=note_info,
            cached=False,
        )

    if not isinstance(raw_payload, dict):
        logger.warning("Unexpected non-dict payload from LLM: %r", type(raw_payload))
        return _finalize_result(
            _unclear_result(
                "Model returned an unexpected response format; flagged for manual review."
            ),
            note_info=note_info,
            cached=False,
        )

    base_result = _normalize_payload(raw_payload)

    # Cache only valid model classifications; transient API errors stay uncached.
    if use_cache and image_hash:
        with _CACHE_LOCK:
            _CLASSIFICATION_CACHE[image_hash] = dict(base_result)

    return _finalize_result(base_result, note_info=note_info, cached=False)
