# P3 Dedupe & Fake-Photo Defence (`feat/dedupe`)

## Fake-Photo Defence (`backend/photo_check.py`)

`check_photo(image_bytes, claimed_lat, claimed_lng, known_hashes)` produces soft signals and an authenticity score (`0..100`) without silently rejecting citizen reports.

- **`PHOTO_REUSED`** (`-50`): Computes perceptual hash (`imagehash.phash`) and checks Hamming distance `<= 8` against `known_hashes`.
- **`NO_EXIF`** (`-15`): Missing EXIF metadata (soft signal only, common for WhatsApp/screenshots).
- **`GPS_MISMATCH`** (`-30`): EXIF GPS coordinates are more than `200 m` from claimed GPS (Haversine distance).
- **`OLD_PHOTO`** (`-20`): EXIF capture timestamp (`DateTimeOriginal` / `DateTimeDigitized` / `Image DateTime`) is older than `24 hours`.
- **`EDITED_SOFTWARE`** (`-20`): EXIF `Software` tag matches editing/AI/messenger tools (e.g. Photoshop, GIMP, Snapseed, WhatsApp).

## Deduplication (`backend/dedupe.py`)

`find_duplicate(new_report, open_tickets)` runs a 3-step pipeline with named thresholds at the top of the file:

1. **Haversine distance filter**: `MAX_DISTANCE_M = 50.0` (`DANGER_MAX_DISTANCE_M = 20.0` for `open_manhole` and `live_wire`).
2. **Exact category match**: Never merges across different categories.
3. **Multilingual semantic similarity**: Uses local `paraphrase-multilingual-MiniLM-L12-v2` (`sentence-transformers`) on `note_en` vs nearby ticket descriptions.
   - `similarity >= 0.78`: returns `"merge"` with distance, category, and similarity reason.
   - `0.55 <= similarity < 0.78`: calls Gemini vision judge via `backend/llm.py` (with both photos, cached in `_JUDGE_CACHE`); falls back to `"review"` if photos or judge are unavailable.
   - `similarity < 0.55`: returns `"new"`.

## Threshold Tuning (`tuning/tune_thresholds.py`)

Evaluates `tuning/labeled_pairs.json` across distance (`20..75 m`) and similarity (`0.65..0.85`) thresholds using local multilingual MiniLM and prints a Markdown table of Precision, Recall, and False-Merge Rate:

```bash
python -m tuning.tune_thresholds
```

## Proof-of-Fix Stretch Check (`verify_proof_of_fix` in `backend/photo_check.py`)

Accepts closure only when the `after_photo` EXIF GPS is within `30 m` (`PROOF_OF_FIX_MAX_DISTANCE_M = 30.0`) of the original issue and the vision judge confirms the same physical location; otherwise returns `status = "needs_review"`.

## Setup & Tests

```bash
python -m venv .venv
.venv\Scripts\activate
pip install -r backend/requirements.txt -r req-dedupe.txt
pytest tests/test_photo_check.py tests/test_dedupe.py -v
```

## Demo Seed Scenarios (`seed/demo_scenarios.json`)

- `seed/demo_underpass_angle1.jpg`, `seed/demo_underpass_angle2.jpg`: Flooded underpass cluster within 40 m (`12.9716, 77.5946`).
- `seed/demo_pothole_street.jpg`, `seed/demo_garbage_street.jpg`: Pothole and garbage pile 15 m apart on the same street (`12.9725, 77.5955` vs `12.972635, 77.5955`).
- `seed/demo_open_manhole_300m.jpg`: Open manhole 300 m away (`12.9743, 77.5946`).
- `seed/sample_pothole_no_exif.jpg`, `seed/sample_waterlogging_edited.jpg`: Stripped-EXIF and edited-software test photos.

