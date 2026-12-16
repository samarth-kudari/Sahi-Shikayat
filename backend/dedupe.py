"""P3 Deduplication: Haversine radius + category + multilingual MiniLM + Gemini vision judge.

Follows SPEC.md contract:
- Distance filter: 50 m (20 m for danger categories: open_manhole, live_wire)
- Category filter: exact category match required
- Semantic similarity: local paraphrase-multilingual-MiniLM-L12-v2 on note_en
- Borderline similarity only: cached Gemini vision judge via backend/llm.py
- Decision: "merge" | "new" | "review" with plain-English reasons (never silent merge)
"""

from __future__ import annotations

import base64
import hashlib
import json
import math
import os
from pathlib import Path
from typing import Any, Callable

from dotenv import load_dotenv

# Named thresholds and configuration constants (easy to tune & defend in Q&A).
MAX_DISTANCE_M = 50.0
DANGER_MAX_DISTANCE_M = 20.0
SIMILARITY_MERGE_THRESHOLD = 0.78
SIMILARITY_BORDERLINE_LOW = 0.55
MULTILINGUAL_MODEL_NAME = "paraphrase-multilingual-MiniLM-L12-v2"
DANGER_CATEGORIES = {"open_manhole", "live_wire"}
CLOSED_STATUSES = {"resolved", "rejected"}
EARTH_RADIUS_M = 6_371_000.0
JUDGE_CACHE_MAX_SIZE = 512

VISION_JUDGE_PROMPT = (
    "You are comparing two civic issue photos from nearby locations with the same category. "
    "Decide whether both photos show the SAME physical problem/location (for example, the same "
    "pothole, garbage pile, or manhole from a slightly different angle) or TWO DIFFERENT issues. "
    'Respond strictly as JSON: {"same_issue": true or false, "reason": "one concise sentence"}.'
)

# Lazily initialized SentenceTransformer instance and cached vision-judge verdicts.
_EMBEDDER: Any = None
_JUDGE_CACHE: dict[tuple[str, str, str], dict[str, Any]] = {}


def clear_judge_cache() -> None:
    """Clear the in-memory vision judge cache (useful between test runs)."""
    _JUDGE_CACHE.clear()


def _haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Great-circle distance in meters between two WGS84 coordinates."""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lng2 - lng1)
    a = math.sin(dphi / 2.0) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2.0) ** 2
    return 2.0 * EARTH_RADIUS_M * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))


def _get_embedder() -> Any:
    """Lazily load local multilingual MiniLM once per process."""
    global _EMBEDDER
    if _EMBEDDER is None:
        from sentence_transformers import SentenceTransformer

        _EMBEDDER = SentenceTransformer(MULTILINGUAL_MODEL_NAME)
    return _EMBEDDER


def _compute_text_similarities(query_text: str, candidate_texts: list[str]) -> list[float]:
    """Compute cosine similarity (0..1) between query_text and each candidate_text."""
    if not candidate_texts:
        return []
    embedder = _get_embedder()
    vectors = embedder.encode([query_text, *candidate_texts], normalize_embeddings=True)
    query_vec = vectors[0]
    scores: list[float] = []
    for cand_vec in vectors[1:]:
        dot = float(sum(float(a) * float(b) for a, b in zip(query_vec, cand_vec)))
        scores.append(max(0.0, min(1.0, dot)))
    return scores


def _clean_ticket_text(ticket: dict[str, Any]) -> str:
    """Build representative text for an existing ticket without category-prefix boilerplate."""
    note_en = str(ticket.get("note_en") or "").strip()
    if note_en:
        return note_en

    title = str(ticket.get("title") or "").strip()
    category_label = str(ticket.get("category") or "").replace("_", " ").strip()
    if title.lower().endswith("issue reported"):
        title = ""
    elif category_label and title.lower().startswith(f"{category_label.lower()}:"):
        title = title[len(category_label) + 1 :].strip()

    ai_reason = str(ticket.get("ai_reason") or "").strip()
    if title and ai_reason and ai_reason.lower() not in title.lower():
        return f"{title}. {ai_reason}"
    return title or ai_reason


def _resolve_photo_bytes(record: dict[str, Any], url_keys: tuple[str, ...]) -> bytes:
    """Read image bytes from payload fields or a local /uploads/... path if available."""
    for key in ("image_bytes", "photo_bytes"):
        raw = record.get(key)
        if isinstance(raw, (bytes, bytearray)) and len(raw) > 0:
            return bytes(raw)

    for url_key in url_keys:
        url = str(record.get(url_key) or "").strip()
        if not url or url.startswith(("http://", "https://")):
            continue
        candidate_path = Path(url.lstrip("/"))
        if candidate_path.is_file():
            try:
                return candidate_path.read_bytes()
            except OSError:
                continue
    return b""


def _photo_cache_token(record: dict[str, Any], photo_bytes: bytes, fallback_id: str) -> str:
    """Stable hash token for caching vision-judge decisions without holding image bytes."""
    p_hash = str(record.get("photo_hash") or "").strip()
    if p_hash:
        return p_hash
    if photo_bytes:
        return hashlib.sha256(photo_bytes).hexdigest()[:16]
    return fallback_id


def _parse_judge_response(raw_response: Any) -> dict[str, Any] | None:
    """Parse JSON or dict output from llm.py vision judge into {same_issue, reason}."""
    parsed = raw_response
    if isinstance(raw_response, str):
        cleaned = raw_response.strip()
        if cleaned.startswith("```"):
            lines = [ln for ln in cleaned.splitlines() if not ln.strip().startswith("```")]
            cleaned = "\n".join(lines).strip()
        try:
            parsed = json.loads(cleaned)
        except json.JSONDecodeError:
            start = cleaned.find("{")
            end = cleaned.rfind("}")
            if start != -1 and end > start:
                try:
                    parsed = json.loads(cleaned[start : end + 1])
                except json.JSONDecodeError:
                    return None
            else:
                return None

    if not isinstance(parsed, dict) or "same_issue" not in parsed:
        return None
    if not isinstance(parsed["same_issue"], bool):
        return None

    reason = str(parsed.get("reason") or "").strip() or "Vision judge evaluated both photos."
    return {"same_issue": parsed["same_issue"], "reason": reason}


def _get_llm_config() -> tuple[str, str, str, str]:
    """Load LLM credentials from backend/.env; raise clear errors naming missing vars."""
    backend_env = Path(__file__).with_name(".env")
    if backend_env.is_file():
        load_dotenv(backend_env, override=False)
    load_dotenv(override=False)

    api_key = os.getenv("LLM_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("Missing required environment variable: LLM_API_KEY")

    model_name = os.getenv("LLM_MODEL", "").strip()
    if not model_name:
        raise RuntimeError("Missing required environment variable: LLM_MODEL")

    nvidia_key = os.getenv("NVIDIA_API_KEY", "").strip()
    nvidia_model = os.getenv("NVIDIA_MODEL", "").strip()
    return api_key, model_name, nvidia_key, nvidia_model


def _call_gemini_vision(
    image_a: bytes, image_b: bytes, prompt: str, *, api_key: str, model_name: str
) -> dict[str, Any] | None:
    """Compare two photos via google-genai SDK using configured LLM_API_KEY and LLM_MODEL."""
    from google import genai
    from google.genai import types

    http_options = types.HttpOptions(
        timeout=20000,
        retry_options=types.HttpRetryOptions(attempts=2),
    )
    client = genai.Client(api_key=api_key, http_options=http_options)
    response = client.models.generate_content(
        model=model_name,
        contents=[
            prompt,
            types.Part.from_bytes(data=image_a, mime_type="image/jpeg"),
            types.Part.from_bytes(data=image_b, mime_type="image/jpeg"),
        ],
    )
    return _parse_judge_response(getattr(response, "text", None))


def _call_nvidia_vision(
    image_a: bytes, image_b: bytes, prompt: str, *, api_key: str, model_name: str
) -> dict[str, Any] | None:
    """Fallback vision comparison via NVIDIA NIM OpenAI-compatible chat endpoint."""
    import httpx

    b64_a = base64.b64encode(image_a).decode("ascii")
    b64_b = base64.b64encode(image_b).decode("ascii")
    resp = httpx.post(
        "https://integrate.api.nvidia.com/v1/chat/completions",
        headers={"Authorization": f"Bearer {api_key}"},
        json={
            "model": model_name,
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": prompt},
                        {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b64_a}"}},
                        {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b64_b}"}},
                    ],
                }
            ],
            "max_tokens": 1500,
            "temperature": 0.0,
        },
        timeout=30.0,
    )
    resp.raise_for_status()
    message = resp.json()["choices"][0]["message"]
    content = message.get("content") or message.get("reasoning_content") or ""
    return _parse_judge_response(content)


def _call_llm_vision_judge(image_a: bytes, image_b: bytes) -> dict[str, Any] | None:
    """Invoke P2's backend/llm.py if available, else Gemini with NVIDIA fallback."""
    try:
        from backend import llm as llm_module  # type: ignore[import-not-found]
    except ImportError:
        llm_module = None

    if llm_module is not None:
        for fn_name in ("judge_same_issue", "compare_issue_photos", "call_vision_json"):
            fn = getattr(llm_module, fn_name, None)
            if callable(fn):
                return _parse_judge_response(fn(image_a, image_b, VISION_JUDGE_PROMPT))

    api_key, model_name, nvidia_key, nvidia_model = _get_llm_config()
    try:
        return _call_gemini_vision(
            image_a, image_b, VISION_JUDGE_PROMPT, api_key=api_key, model_name=model_name
        )
    except Exception:
        if nvidia_key and nvidia_model:
            return _call_nvidia_vision(
                image_a, image_b, VISION_JUDGE_PROMPT, api_key=nvidia_key, model_name=nvidia_model
            )
        raise


def _run_borderline_judge(
    *,
    new_report: dict[str, Any],
    ticket: dict[str, Any],
    category: str,
    judge_fn: Callable[[bytes, bytes, str], Any] | None,
) -> tuple[dict[str, Any] | None, str]:
    """Check cache first, then run vision judge for borderline photo comparison."""
    new_bytes = _resolve_photo_bytes(new_report, ("photo_url",))
    ticket_bytes = _resolve_photo_bytes(ticket, ("primary_photo_url", "photo_url"))
    if not new_bytes or not ticket_bytes:
        return None, "Both photos are required for borderline vision verification."

    key = (
        _photo_cache_token(new_report, new_bytes, "new"),
        _photo_cache_token(ticket, ticket_bytes, f"ticket-{ticket.get('id')}"),
        category,
    )
    if key in _JUDGE_CACHE:
        return _JUDGE_CACHE[key], "cached"

    try:
        raw = (
            judge_fn(new_bytes, ticket_bytes, VISION_JUDGE_PROMPT)
            if judge_fn is not None
            else _call_llm_vision_judge(new_bytes, ticket_bytes)
        )
        verdict = _parse_judge_response(raw)
    except Exception as exc:
        return None, f"Vision judge unavailable ({type(exc).__name__}: {exc})."

    if verdict is None:
        return None, "Vision judge unavailable or returned unparseable output."

    if len(_JUDGE_CACHE) >= JUDGE_CACHE_MAX_SIZE:
        _JUDGE_CACHE.clear()
    _JUDGE_CACHE[key] = verdict
    return verdict, "live"


def find_duplicate(
    new_report: dict[str, Any],
    open_tickets: list[dict[str, Any]],
    *,
    judge_fn: Callable[[bytes, bytes, str], Any] | None = None,
) -> dict[str, Any]:
    """Determine whether new_report duplicates an existing open ticket.

    Args:
        new_report: {"lat", "lng", "category", "note_en", "danger", "photo_hash", ...}
        open_tickets: open/in_progress/needs_review ticket dicts
        judge_fn: optional override callable(image_a, image_b, prompt) for deterministic tests

    Returns:
        {
            "decision": "merge" | "new" | "review",
            "ticket_id": int | None,
            "distance_m": float | None,
            "similarity": float,
            "reasons": list[str],
        }
    """
    try:
        new_lat = float(new_report["lat"])
        new_lng = float(new_report["lng"])
    except (KeyError, TypeError, ValueError):
        return {
            "decision": "review",
            "ticket_id": None,
            "distance_m": None,
            "similarity": 0.0,
            "reasons": ["Missing or invalid GPS coordinates; routed to officer review."],
        }

    category = str(new_report.get("category") or "unclear").strip().lower()
    is_danger = bool(new_report.get("danger", False)) or (category in DANGER_CATEGORIES)
    radius_m = DANGER_MAX_DISTANCE_M if is_danger else MAX_DISTANCE_M

    # Step 1 & Step 2: filter open tickets by Haversine radius and exact category match.
    candidates: list[tuple[dict[str, Any], float, str]] = []
    for ticket in open_tickets or []:
        status = str(ticket.get("status") or "open").strip().lower()
        if status in CLOSED_STATUSES:
            continue

        ticket_category = str(ticket.get("category") or "").strip().lower()
        if ticket_category != category:
            continue

        try:
            t_lat = float(ticket["lat"])
            t_lng = float(ticket["lng"])
        except (KeyError, TypeError, ValueError):
            continue

        dist_m = _haversine_m(new_lat, new_lng, t_lat, t_lng)
        if dist_m <= radius_m:
            candidates.append((ticket, dist_m, _clean_ticket_text(ticket)))

    if not candidates:
        return {
            "decision": "new",
            "ticket_id": None,
            "distance_m": None,
            "similarity": 0.0,
            "reasons": [
                f"new: no open {category} ticket within {int(radius_m)} m"
            ],
        }

    # Never auto-merge ambiguous "unclear" reports without human triage.
    if category == "unclear":
        nearest_ticket, nearest_dist, _ = min(candidates, key=lambda item: item[1])
        return {
            "decision": "review",
            "ticket_id": nearest_ticket.get("id"),
            "distance_m": round(nearest_dist, 1),
            "similarity": 0.0,
            "reasons": [
                f"review: {round(nearest_dist)} m from ticket #{nearest_ticket.get('id')}, "
                "but category is unclear"
            ],
        }

    # Step 3: multilingual MiniLM semantic similarity on note_en vs nearby candidate descriptions.
    new_note = str(new_report.get("note_en") or "").strip()
    if new_note and all(text for _, _, text in candidates):
        similarities = _compute_text_similarities(new_note, [text for _, _, text in candidates])
    else:
        # Missing text on an otherwise nearby same-category candidate stays borderline for review/vision.
        similarities = [
            _compute_text_similarities(new_note, [text])[0]
            if (new_note and text)
            else SIMILARITY_BORDERLINE_LOW
            for _, _, text in candidates
        ]

    best_idx = max(
        range(len(candidates)),
        key=lambda i: (similarities[i], -candidates[i][1]),
    )
    best_ticket, best_dist, _ = candidates[best_idx]
    best_sim = round(similarities[best_idx], 4)
    best_id = best_ticket.get("id")
    dist_rounded = round(best_dist, 1)

    if best_sim >= SIMILARITY_MERGE_THRESHOLD:
        return {
            "decision": "merge",
            "ticket_id": best_id,
            "distance_m": dist_rounded,
            "similarity": best_sim,
            "reasons": [
                f"merged: {round(best_dist)} m, same category ({category}), similarity {best_sim:.2f}"
            ],
        }

    if best_sim >= SIMILARITY_BORDERLINE_LOW:
        verdict, status_note = _run_borderline_judge(
            new_report=new_report,
            ticket=best_ticket,
            category=category,
            judge_fn=judge_fn,
        )
        if verdict is not None:
            cache_tag = " (cached judge)" if status_note == "cached" else ""
            if verdict["same_issue"]:
                return {
                    "decision": "merge",
                    "ticket_id": best_id,
                    "distance_m": dist_rounded,
                    "similarity": best_sim,
                    "reasons": [
                        f"merged: {round(best_dist)} m, same category ({category}), "
                        f"borderline similarity {best_sim:.2f}, vision judge confirmed{cache_tag}: "
                        f"{verdict['reason']}"
                    ],
                }
            return {
                "decision": "new",
                "ticket_id": None,
                "distance_m": dist_rounded,
                "similarity": best_sim,
                "reasons": [
                    f"new: {round(best_dist)} m from ticket #{best_id}, similarity {best_sim:.2f}, "
                    f"vision judge saw different issue{cache_tag}: {verdict['reason']}"
                ],
            }

        return {
            "decision": "review",
            "ticket_id": best_id,
            "distance_m": dist_rounded,
            "similarity": best_sim,
            "reasons": [
                f"review: {round(best_dist)} m from ticket #{best_id}, same category ({category}), "
                f"borderline similarity {best_sim:.2f}; {status_note}"
            ],
        }

    return {
        "decision": "new",
        "ticket_id": None,
        "distance_m": dist_rounded,
        "similarity": best_sim,
        "reasons": [
            f"new: {round(best_dist)} m from ticket #{best_id}, same category ({category}), "
            f"but low similarity {best_sim:.2f} (< {SIMILARITY_BORDERLINE_LOW:.2f})"
        ],
    }
