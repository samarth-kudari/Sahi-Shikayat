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

## Verify

```powershell
cd frontend
npm test
npm run build
```
