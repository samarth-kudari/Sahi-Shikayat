# Sahi-Shikayat — Technical Specification & Team Contract (PS-6)

This file is the source of truth for P1 (Backend), P2 (AI Classification), P3 (Dedupe & Fake-Photo Defence), and P4 (Frontend).

---

## 1. Categories & Danger Rules

Allowed `category` values (exact lowercase strings):
- `pothole`
- `garbage`
- `waterlogging`
- `streetlight`
- `open_manhole` (**danger**)
- `live_wire` (**danger**)
- `fallen_tree`
- `other`
- `unclear`

Danger-to-life categories: `{"open_manhole", "live_wire"}`.
If `category` is in the danger set, `danger` MUST be `True`.

---

## 2. Module Function Signatures

### `backend/classifier.py` (Owned by P2 after skeleton)
```python
def classify(image_bytes: bytes, note_en: str) -> dict:
    """
    Returns:
        {
            "category": str,      # one of the 9 categories above
            "severity": int,      # 1..5
            "danger": bool,       # True for open_manhole, live_wire, or life-threatening hazard
            "confidence": float,  # 0.0..1.0
            "reason": str,        # plain-English explanation
        }
    """
```

### `backend/photo_check.py` (Owned by P3 after skeleton)
```python
def check_photo(
    image_bytes: bytes,
    claimed_lat: float,
    claimed_lng: float,
    known_hashes: list[str] | None = None,
) -> dict:
    """
    Returns:
        {
            "flags": list[dict],  # [{"code": str, "reason": str}], soft signals, never silent rejection
            "score": int,         # 0..100 authenticity score
            "exif": dict,         # extracted EXIF summary (camera, timestamp, gps, software)
            "phash": str,         # perceptual hash string for storage in Report.photo_hash
        }
    """
```
Allowed `flags[].code` values:
- `PHOTO_REUSED`
- `NO_EXIF`
- `GPS_MISMATCH`
- `OLD_PHOTO`
- `EDITED_SOFTWARE`

### `backend/dedupe.py` (Owned by P3 after skeleton)
```python
def find_duplicate(new_report: dict, open_tickets: list[dict]) -> dict:
    """
    new_report: {"lat": float, "lng": float, "category": str, "note_en": str, "danger": bool, "photo_hash": str}
    open_tickets: list of open/in_progress/needs_review ticket dicts with id, lat, lng, category, title, ai_reason

    Returns:
        {
            "decision": str,          # "merge" | "new" | "review"
            "ticket_id": int | None,  # matched ticket id when decision is "merge" or "review"
            "distance_m": float | None,
            "similarity": float,      # 0.0..1.0
            "reasons": list[str],     # plain-English reasons
        }
    """
```
Merge policy:
- Merge only if within **50 m** (**20 m** for `danger == True`) AND **same category** AND **similarity passes**.
- Borderline matches MUST return `decision = "review"` (never silent merge or silent drop).

---

## 3. SLA & Priority Formulas

- **SLA hours (`sla_hours`)**:
  - `danger == True`: `4` hours
  - `severity in (4, 5)`: `24` hours
  - `severity in (2, 3)`: `72` hours
  - `severity == 1`: `168` hours (7 days)

- **Priority score (`priority`)**:
  ```python
  priority = (1 if danger else 0) * 1000 + severity * 100 + min(report_count, 50) * 2 + age_hours * 0.5
  ```

---

## 4. Data Models (`backend/models.py`)

### `Ticket`
- `id`: int (PK)
- `title`: str
- `category`: str
- `severity`: int (1..5)
- `danger`: bool
- `confidence`: float (0..1)
- `ai_reason`: str
- `status`: str (`open`, `in_progress`, `resolved`, `needs_review`, `rejected`)
- `needs_review`: bool
- `review_reason`: str
- `lat`: float
- `lng`: float
- `address_hint`: str
- `ward`: str
- `report_count`: int
- `priority` (alias `priority_score` in JSON): float
- `sla_hours`: int
- `sla_deadline` (alias `sla_due` in JSON): datetime (UTC)
- `sla_breached`: bool (`True` when current time or `resolved_at` is past `sla_due`, except `rejected`)
- `created_at`: datetime (UTC)
- `updated_at`: datetime (UTC)
- `resolved_at`: datetime | None
- `primary_photo_url`: str | None
- `after_photo_url`: str | None
- `resolution_note`: str

### `Report`
- `id`: int (PK)
- `ticket_id`: int | None (FK -> `ticket.id`)
- `note`: str
- `note_en`: str
- `language`: str
- `lat`: float
- `lng`: float
- `photo_url`: str
- `photo_hash`: str
- `photo_score`: int (0..100)
- `fake_flags_json`: str (JSON list of `{"code": ..., "reason": ...}`)
- `exif_json`: str (JSON dict)
- `category`: str
- `severity`: int
- `danger`: bool
- `confidence`: float
- `ai_reason`: str
- `dedupe_decision`: str (`new`, `merge`, `review`)
- `dedupe_distance_m`: float | None
- `dedupe_similarity`: float | None
- `dedupe_reasons_json`: str (JSON list of strings)
- `created_at`: datetime (UTC)

---

## 5. REST Endpoints (`backend/main.py`)

- `POST /reports` — multipart form (`lat`, `lng`, `note`, `note_en`, `language`, `ward`, optional `photo`) -> extracts EXIF via `exifread`, runs `check_photo()` -> `classify()` -> `find_duplicate()` -> creates/merges ticket; returns `{report, ticket, decision_reasons, exif, photo_check, classification, dedupe}`
- `POST /transcribe` — multipart form (`audio`: `.webm` or `.wav`) -> transcribes verbatim in spoken language via `google-genai` (`LLM_MODEL`); returns `{transcript, language, language_name, model}` or explicit 400/429/503/504 error for typed fallback
- `GET /tickets` — list tickets sorted by `priority DESC` (optional query filters: `status`, `category`, `danger`)
- `GET /tickets/{id}` — ticket details + attached reports (with soft fake flags and photo URLs)
- `PATCH /tickets/{id}` — update `status`, `resolution_note`, `ward`, optional `after_photo` (supports JSON or multipart form; runs `verify_proof_of_fix` when resolving with `after_photo` and routes to `needs_review` if unverified)
- `GET /review-queue` — tickets needing review (`needs_review == True` or `status == "needs_review"`) or carrying flagged reports
- `POST /review/{ticket_id}` — officer review decision (`action`: `approve` | `split` | `merge` | `reject`, optional `target_ticket_id`, `category`, `severity`, `note`)
- `POST /seed/reset` — resets DB and loads starter demo tickets
- `POST /seed/scenario` — runs all reports from `seed/` through the real pipeline, caching `classify()` results by image SHA-256 hash (`?use_cache=true&reset=true`)
- Static files: `/uploads/...` served from `uploads/`
