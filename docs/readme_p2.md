# P2 — AI Classification (`feat/ai`)

## Owned Files
- `backend/llm.py` — Thin `google-genai` JSON wrapper with `.env` config, ms timeout, 2 retries + exponential backoff, 429 `Retry-After`/cooldown handling, and explicit exceptions (`LLMConfigError`, `LLMTimeoutError`, `LLMRateLimitError`, `LLMResponseError`, `LLMError`).
- `backend/classifier.py` — `classify(image_bytes, note_en)` returning strict triage output (`category`, `severity`, `danger`, `confidence`, `reason`, `needs_review`).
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
- **Danger invariant**: `open_manhole` and `live_wire` always force `danger=True`.
- **Non-civic / uncertain handling**:
  - Corrupt/non-image payloads short-circuit before calling Gemini (`category="unclear"`, `needs_review=True`).
  - Non-civic photos or `confidence < 0.40` force `category="unclear"`, `severity=1`, `danger=False`, `needs_review=True`.
  - `0.40 <= confidence < 0.55` keeps the candidate category but sets `needs_review=True`.
  - Gemini errors (`LLMError`, timeouts, 429 exhaustion) are logged and returned as `category="unclear"`, `needs_review=True` with the exact error reason—never silently swallowed or mocked.

## Verification Commands
Run unit tests:
```powershell
python -m pytest tests/test_classifier.py -v
```
Run folder table evaluation on real images (requires `.env`):
```powershell
python eval/run_folder.py path\to\images
```
