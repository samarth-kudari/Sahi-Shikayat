# P4 Frontend — Sahi-Shikayat (Split Citizen & Officer App)

One React + Vite + Leaflet PWA cleanly separated into three route groups so citizen and officer controls never mix:

- `frontend/src/citizen/` — Mobile-first (`390px`) citizen routes: `/` (Report) and `/map` (Public Map, read-only). Zero officer controls, status buttons, review actions, or seed triggers.
- `frontend/src/officer/` — Desktop-first (`900px+`, tablet-friendly) officer routes: `/officer` (Priority Queue), `/officer/review` (Review Queue), `/officer/resolved` (Resolved History). Zero citizen report forms.
- `frontend/src/shared/` — Shared design tokens (`tokens.css`), `i18n` (`en.json`, `hi.json`), `SPEC.md`-only API client (`api.js`), live SLA countdown hook (`useSlaCountdown.js`), visibility-aware 15s poller, image compressor (`~1280px`), and status/severity/flag chips.

## Setup & Environment (`frontend/.env`)

```powershell
cd frontend
Copy-Item .env.example .env
npm install
npm run dev
```

Environment variables in `frontend/.env` (never commit `.env`):
- `VITE_API_BASE_URL=http://localhost:8000`
- `VITE_OFFICER_PIN=` — PIN required on `/officer*` gate.
- `VITE_OFFICER_KEY=` — Sent as `X-Officer-Key` header on officer-only API calls.

> **Security Note (Honest Demo Disclaimer):** The officer PIN screen (`VITE_OFFICER_PIN`) and `X-Officer-Key` header (`VITE_OFFICER_KEY`) are **demo-level protection only, not real authentication**, because Vite environment variables are bundled into client-side JavaScript. Production deployment requires server-side sessions or OAuth/JWT authentication.

## Verify Tests & Build

```powershell
cd frontend
npm test
npm run build
```

---

## Step 7 — Role Isolation & Real-Phone Verification Checklist

### A. Confirm Citizen Can Never Reach Officer Actions
1. Open `/` (`http://localhost:5173/`) and `/map` on mobile (`390px`):
   - Bottom bar shows only **Report** and **Public Map** — no Officer link, no **Run demo scenario** button, no status buttons, and no Merge/Split/Reject buttons.
   - Tap any marker on `/map`: the Ticket Drawer shows only read-only status, `"N reports"`, severity, SLA countdown, reasons, and Before/After tiles (`pending` until resolved).
2. Navigate directly to `/officer`, `/officer/review`, or `/officer/resolved`:
   - Officer PIN Gate blocks all three routes until `VITE_OFFICER_PIN` is entered.
   - Wrong PIN shows `Incorrect PIN. Try again.` and does not unlock.
3. Inspect Network tab (`DevTools -> Network`):
   - On `/`, neither `PublicMapPage` (Leaflet) nor `OfficerShell` JS chunks load until navigated to.
   - Officer calls (`GET /review-queue`, `PATCH /tickets/{id}`, `POST /review/{id}`, `POST /seed/scenario`) carry `X-Officer-Key` (when `VITE_OFFICER_KEY` is set); citizen `POST /reports` and `POST /transcribe` do not.

### B. Real-Phone End-to-End Test (Android / iOS on Same Wi-Fi)
1. Start backend exposed to LAN:
   ```powershell
   .\.venv\Scripts\python.exe -m uvicorn backend.main:app --reload --host 0.0.0.0 --port 8000
   ```
2. Find laptop IPv4 (`ipconfig`), set `frontend/.env` `VITE_API_BASE_URL=http://<LAPTOP_IP>:8000`, and start Vite:
   ```powershell
   npm --prefix frontend run dev -- --host
   ```
3. **HTTPS requirement for GPS & Microphone:** Mobile browsers block `navigator.geolocation` and `MediaRecorder` over plain `http://<LAPTOP_IP>:5173`. Use either:
   - USB `adb reverse tcp:5173 tcp:5173` + `adb reverse tcp:8000 tcp:8000` (open `http://localhost:5173` on phone), **or**
   - An HTTPS tunnel (e.g. `npx localtunnel --port 5173` / `cloudflared tunnel --url http://localhost:5173`).
4. **Citizen -> Officer Live Demo Flow:**
   - **Phone (`/`):** Tap **Take Photo**, confirm `GPS locked, within N m`, tap **Voice Note** (or type a note), tap **Submit Report** → verify Result Card shows decision banner, `"N of 5"`, `WHY WE DECIDED THIS`, soft photo notices, and SLA window.
   - **Phone (`/map`):** Switch to **Public Map**, tap the new marker → confirm read-only drawer shows your ticket and `After: pending`.
   - **Laptop (`/officer`):** Unlock with `VITE_OFFICER_PIN`, click **Run demo scenario** → confirm `"X reports became Y tickets"` updates and danger tickets pin to the top with red `DANGER` rows and `BREACHED` SLA timers.
   - **Laptop (`/officer/review` & Resolve):** Test **Merge / Split / Reject** on flagged items, then click **Resolved** on a ticket, upload an after-photo → confirm Before/After slider appears (or `needs_review` reason if proof-of-fix flags it).
   - **Language Toggle (`EN | हिंदी`):** Toggle on both phone Citizen screens and laptop Officer screens and confirm all text updates immediately.
