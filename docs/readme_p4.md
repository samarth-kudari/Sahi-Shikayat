# P4 Frontend — Sahi Shikayat (Civic Issue Triage PWA)

Mobile-first React + Vite + Leaflet PWA for citizen reporting, live public map browsing, ward-officer triage, and suspicious-report review.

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

## Screens Implemented

1. **Report Issue**: Photo capture/upload, auto GPS (`Retry GPS` + manual fallback), multilingual note + `MediaRecorder` voice note (`POST /transcribe`), `POST /reports`, and result card.
2. **Public Map**: Leaflet + OpenStreetMap tiles plotting `GET /tickets` with severity-colored markers, pulsing red danger pins, `report_count` badges, and a tap-to-open ticket drawer (SLA countdown, decision reasons, Before/After photos).
3. **Officer Dashboard**: Queue sorted by `priority_score` / `priority` with active danger tickets pinned on top, live SLA countdowns turning red when breached, status actions (`open`, `assigned`, `in_progress`, `resolved`) with after-photo upload on resolve, and an interactive Before/After photo slider.
4. **Review Queue**: Lists `GET /review-queue`, renders fake-photo flags as chips alongside their plain-English reasons, and dispatches `approve`, `split`, and `reject` actions to `POST /review/{ticket_id}`.
