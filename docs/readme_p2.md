# P2 — AI Classification (`feat/ai`)

## Owned Files
- `backend/llm.py` — Thin `google-genai` JSON wrapper (`generate_json_from_image`, `generate_json_from_text`) with `.env` config, ms timeout, 2 retries + exponential backoff, `429` `Retry-After`/cooldown handling, and explicit exceptions (`LLMConfigError`, `LLMTimeoutError`, `LLMRateLimitError`, `LLMResponseError`, `LLMError`).
- `backend/classifier.py` — `classify(image_bytes, note_en)` + `prepare_note(note)` + `apply_danger_override(result, note, note_en)` with SHA-256 image caching, `0.60` confidence review gate, and deterministic EN/HI/Hinglish/MR safety override.
- `eval/run_folder.py` — CLI runner that classifies every image in a folder and prints a formatted table + summary.
- `tests/test_classifier.py` — Deterministic unit tests (mocked SDK/LLM, real Pillow image parsing).
- `req-ai.txt` — Approved P2 Python dependencies.

## Environment Variables (`.env`, never committed)
```env
LLM_API_KEY=your_gemini_api_key
LLM_MODEL=gemini-2.5-flash
```

## Contract & Q&A Notes
- **Categories**: `pothole`, `garbage`, `waterlogging`, `streetlight`, `open_manhole`, `live_wire`, `fallen_tree`, `other`, `unclear`.
- **Danger override layer**: `open_manhole`, `live_wire`, or hazard keywords (`manhole`, `open drain cover`, `naked wire`, `current`, `sparking`, plus Hindi/Hinglish/Marathi equivalents like `खुल[ाी] मैनहोल`, `नंगा तार`, `करंट`, `चिंगारी`, `उघडे मॅनहोल`, `ठिणगी`) force `danger=True` and `severity >= 4`.
- **Note language handling**: `prepare_note()` detects the note language and translates non-English/Hinglish/Marathi notes into English `note_en` while keeping the original `note` verbatim.
- **Confidence & uncertainty gate**: `confidence < 0.60` or `category == "unclear"` returns `needs_review=True` with a clear reason. Failures (`LLMError`, timeouts, `429`, corrupt images) never invent results and are never cached.
- **SHA-256 cache**: Successful vision results are cached in memory by `sha256(image_bytes)` so repeated demo runs are instant and avoid burning API quota.

## Verification Commands
Run unit tests:
```powershell
python -m pytest tests/test_classifier.py -v
```
Run folder table evaluation on real images (requires `.env`):
```powershell
python eval/run_folder.py path\to\images
```
