# P3 Dedupe & Fake-Photo Defence (`feat/dedupe`)

## Fake-Photo Defence (`backend/photo_check.py`)

`check_photo(image_bytes, claimed_lat, claimed_lng, known_hashes)` produces soft signals and an authenticity score (`0..100`) without silently rejecting citizen reports.

- **`PHOTO_REUSED`** (`-50`): Computes perceptual hash (`imagehash.phash`) and checks Hamming distance `<= 8` against `known_hashes`.
- **`NO_EXIF`** (`-15`): Missing EXIF metadata (soft signal only, common for WhatsApp/screenshots).
- **`GPS_MISMATCH`** (`-30`): EXIF GPS coordinates are more than `200 m` from claimed GPS (Haversine distance).
- **`OLD_PHOTO`** (`-20`): EXIF capture timestamp (`DateTimeOriginal` / `DateTimeDigitized` / `DateTime`) is older than `24 hours`.
- **`EDITED_SOFTWARE`** (`-20`): EXIF `Software` tag matches editing/AI/messenger tools (e.g. Photoshop, GIMP, Snapseed, WhatsApp).

## Setup & Tests

```bash
python -m venv .venv
.venv\Scripts\activate
pip install -r backend/requirements.txt -r req-dedupe.txt
pytest tests/test_photo_check.py
```
