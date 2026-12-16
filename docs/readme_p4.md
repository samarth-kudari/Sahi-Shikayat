# P4 Frontend — Sahi Shikayat (Civic Issue Triage PWA)

Mobile-first React + Vite + Leaflet PWA for citizen reporting, live public map browsing, ward-officer triage, and suspicious-report review, with full English/Hindi (`EN | हिंदी`) UI toggle and lazy-loaded screens for fast startup on slow 4G.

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

## Screens & Controls

1. **Header & Demo Bar**: `EN | हिंदी` toggle switches all UI text, live `X reports became Y tickets` counter, and **Run Demo Scenario** (`POST /seed/scenario` + reloads the map).
2. **Report Issue**: Camera/gallery photo upload (preserving EXIF), auto GPS (`Retry GPS` + manual fallback), multilingual text + `MediaRecorder` voice note (`POST /transcribe`), `POST /reports`, and result card.
3. **Public Map**: Lazy-loaded Leaflet + OpenStreetMap tiles plotting `GET /tickets` with severity-colored markers, pulsing red danger pins, `report_count` badges, and a tap-to-open ticket drawer.
4. **Officer Dashboard**: Queue sorted by `priority_score` / `priority` with active danger tickets pinned on top, live SLA countdowns turning red when breached, status actions (`open`, `assigned`, `in_progress`, `resolved`) with after-photo upload on resolve, and an interactive Before/After photo slider.
5. **Review Queue**: Lists `GET /review-queue`, renders fake-photo flags as chips alongside their plain-English reasons, and dispatches `approve`, `split`, and `reject` actions to `POST /review/{ticket_id}`.

## Real-Phone End-to-End Test Checklist

1. **Expose Backend & Frontend on LAN / HTTPS**:
   - Start FastAPI with `--host 0.0.0.0 --port 8000` and ensure P1 allows your phone's origin in `CORSMiddleware`.
   - Note: Android Chrome requires **HTTPS** (or `localhost` via `adb reverse`) for `navigator.geolocation` and `MediaRecorder` mic access—use an HTTPS tunnel (`ngrok`/`cloudflared`) or USB `adb reverse tcp:5173 tcp:5173` + `adb reverse tcp:8000 tcp:8000`.
2. **Installability & Slow-4G Check**:
   - Open on a ~360px Android screen in Chrome, throttle Network to **Slow 4G** in DevTools, verify Screen 1 loads first (Leaflet/Officer/Review chunks lazy-load only when tapped) and zero horizontal scrolling occurs.
   - Verify **Add to Home Screen** prompt works via `manifest.webmanifest` + `sw.js`.
3. **Hindi/English Toggle**:
   - Tap `EN` / `हिंदी` and confirm tabs, demo counter, form labels, map legend, officer actions, and review buttons switch immediately.
4. **Citizen Report Flow (Screen 1)**:
   - Confirm GPS auto-locks; test denying permission to verify the error banner + `Retry GPS` + manual coordinate fallback.
   - Tap **Take Photo** (real camera, keeps EXIF), record a short voice note via **Mic Voice Note**, submit, and verify the Result Card (`category`, `severity`, `danger`, `ticket_id`, `report_count`, `reasons`).
5. **Demo Scenario & Map (Screen 2)**:
   - Tap **Run Demo Scenario**, confirm `X reports became Y tickets` updates, map reloads with clustered `report_count` markers and pulsing red danger pins, and tapping a marker opens the drawer with SLA countdown and Before/After photos.
6. **Officer & Review Flows (Screens 3 & 4)**:
   - On **Officer**, verify danger tickets are pinned on top, breached SLAs are red, move a ticket to `resolved` with an after-photo, and drag the Before/After slider.
   - On **Review**, inspect fake-photo flag chips + plain-English reasons and test `Approve`, `Split`, and `Reject`.
