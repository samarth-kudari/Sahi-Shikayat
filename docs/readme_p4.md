# P4 Frontend — Sahi Shikayat (Civic Issue Triage PWA)

Mobile-first React + Vite PWA for citizens to report civic issues and view triage results.

## Setup & Run

```bash
cd frontend
cp .env.example .env   # Set VITE_API_BASE_URL (default: http://localhost:8000)
npm install
npm run dev
```

## Verify Build & Unit Tests

```bash
cd frontend
npm test
npm run build
```

## Screen 1 — Report an Issue

- **Photo capture**: Take a photo via device camera (`capture="environment"`) or pick an existing image.
- **Auto GPS**: Requests browser geolocation on load, shows accuracy, handles denied/timeout/unavailable states, and offers retry + manual coordinate fallback.
- **Multilingual Note & Voice**: Free-text note plus `MediaRecorder` mic recording sent to `POST /transcribe`.
- **Submission & Result Card**: Submits multipart form data to `POST /reports` and displays `category`, `severity`, `danger` badge (`DANGER TO LIFE`), `ticket_id`, `report_count`, photo check flags, and `reasons`.

## Assumed Backend Contract (verify against `SPEC.md`)

- `POST /transcribe`: multipart field `audio` -> `{ text }` (also accepts `transcript` / `note`)
- `POST /reports`: multipart fields `photo`, `lat`, `lng`, `note` -> `{ ticket_id, category, severity, danger, report_count, decision, reasons, flags, sla_hours }`
