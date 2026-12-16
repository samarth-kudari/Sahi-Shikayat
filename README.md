# Sahi-Shikayat (PS-6)

Civic issue triage that fights duplicates and fake/reused photos.

See [SPEC.md](./SPEC.md) for the shared P1–P4 contracts, SLA rules, priority formula, and API details.

## Architecture

```mermaid
flowchart LR
    Citizen["Citizen PWA (Photo, GPS, Voice/Text)"] -->|"POST /transcribe (optional)"| API["FastAPI Backend (main.py + pipeline.py)"]
    Citizen -->|"POST /reports"| API
    API -->|"EXIF + hash + GPS"| PhotoCheck["Fake-Photo Check (photo_check.py + exifread)"]
    API -->|"Image + note"| Classifier["AI Classifier (classifier.py + llm.py / Gemini)"]
    PhotoCheck --> Dedupe["Deduplication Engine (dedupe.py)"]
    Classifier --> Dedupe
    Dedupe -->|"new / merge / review + SLA + priority"| DB["SQLite Database (Ticket & Report + /uploads)"]
    DB -->|"GET /tickets, GET /review-queue"| Dashboard["Public Map & Ward Officer Dashboard"]
    Dashboard -->|"PATCH /tickets/{id} + after_photo, POST /review/{id}"| API
```

## Backend Setup & Run (Windows PowerShell)

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r backend\requirements.txt
copy .env.example .env
uvicorn backend.main:app --reload --port 8000
```

Run tests:

```powershell
pytest -v
```

## Quick API Smoke Tests (`curl`)

```bash
# 1. Health check
curl http://localhost:8000/health

# 2. Seed starter tickets
curl -X POST http://localhost:8000/seed/reset

# 3. Submit a citizen report (photo optional in skeleton)
curl -X POST http://localhost:8000/reports \
  -F "lat=12.9716" \
  -F "lng=77.5946" \
  -F "note=Paani bhar gaya hai" \
  -F "note_en=Waterlogging on main road" \
  -F "language=hi" \
  -F "ward=Ward 110"

# 4. List open/all tickets sorted by priority
curl http://localhost:8000/tickets

# 5. Get single ticket + attached reports
curl http://localhost:8000/tickets/1

# 6. Update ticket status
curl -X PATCH http://localhost:8000/tickets/1 \
  -H "Content-Type: application/json" \
  -d '{"status":"in_progress","resolution_note":"Field team dispatched"}'

# 7. Inspect review queue
curl http://localhost:8000/review-queue

# 8. Resolve a review ticket (approve | merge | reject)
curl -X POST http://localhost:8000/review/3 \
  -H "Content-Type: application/json" \
  -d '{"action":"approve","note":"Verified pothole"}'

# 9. Transcribe voice note (webm or wav, verbatim spoken language)
curl -X POST http://localhost:8000/transcribe \
  -F "audio=@voice_note.webm"

# 10. Run demo scenario from seed/ through real pipeline (image-hash cached)
curl -X POST http://localhost:8000/seed/scenario
```

## Deploy (Docker / Render)

- Build & run locally with Docker:
  ```bash
  docker build -t sahi-shikayat-api .
  docker run -p 8000:8000 --env-file .env sahi-shikayat-api
  ```
- Deploy on Render using [render.yaml](./render.yaml) (set `LLM_API_KEY` and `LLM_MODEL` in Render environment settings).
