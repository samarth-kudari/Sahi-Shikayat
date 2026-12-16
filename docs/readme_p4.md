# P4 Frontend — Sahi Shikayat (Civic Issue Triage PWA)

Mobile-first React + Vite + Leaflet PWA for citizens to report civic issues and browse the live public issue map.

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

## Screen 2 — Public Map

- **Leaflet + OpenStreetMap**: Fetches `GET /tickets` and plots severity-colored markers with a `report_count` badge and red pulsing animation for active `danger` tickets.
- **Ticket Drawer**: Tapping any marker opens a responsive drawer showing `category`, `status`, `report_count`, live `SLA time left`, deduplicated `decision reasons` (enriched from `GET /tickets/{id}`), and Before/After photos.
