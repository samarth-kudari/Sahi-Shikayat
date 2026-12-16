import test from "node:test";
import assert from "node:assert/strict";

import {
  ApiError,
  fetchReviewQueue,
  fetchTickets,
  getApiBaseUrl,
  patchTicket,
  runDemoScenario,
  submitReport,
  submitReviewDecision,
  transcribeAudio,
} from "../src/shared/api.js";
import { formatTemplate, getText } from "../src/shared/i18n/index.js";
import { extractCitizenResultFields } from "../src/citizen/resultUtils.js";
import { extractDrawerReasons, getMarkerVisual } from "../src/citizen/mapUtils.js";
import {
  computeDemoCounts,
  computeOfficerKpis,
  extractReviewFlags,
  extractReviewReasons,
  filterPriorityQueue,
  getDisplayPriorityScore,
  guessMergeCandidateId,
  isProofNeedsReview,
  isTicketBreached,
  sortPriorityQueue,
  verifyOfficerPin,
} from "../src/officer/officerUtils.js";
import {
  clearAuthSession,
  getStoredAuthSession,
  saveCitizenSession,
  saveOfficerSession,
} from "../src/shared/authSession.js";
import { isCitizenRoute, isLoginRoute, isOfficerRoute, normalizeRoute } from "../src/shared/routing.js";
import { computeSlaDisplay } from "../src/shared/useSlaCountdown.js";

test("routing separates citizen and officer route groups cleanly", () => {
  assert.equal(normalizeRoute("/"), "/");
  assert.equal(normalizeRoute("/map/"), "/map");
  assert.equal(normalizeRoute("/unknown"), "/");
  assert.equal(normalizeRoute("/officer"), "/officer");
  assert.equal(normalizeRoute("/officer/review"), "/officer/review");
  assert.equal(normalizeRoute("/officer/resolved"), "/officer/resolved");
  assert.equal(normalizeRoute("/officer/other"), "/officer");

  assert.equal(isCitizenRoute("/"), true);
  assert.equal(isCitizenRoute("/map"), true);
  assert.equal(isCitizenRoute("/officer"), false);

  assert.equal(isOfficerRoute("/officer"), true);
  assert.equal(isOfficerRoute("/officer/review"), true);
  assert.equal(isOfficerRoute("/"), false);
});

test("shared i18n returns both English and Hindi dictionaries", () => {
  const en = getText("en");
  const hi = getText("hi");
  assert.equal(en.citizen.decisionMerge, "You joined an existing report");
  assert.equal(hi.citizen.tabReport, "रिपोर्ट करें");
  assert.equal(
    formatTemplate(en.officer.demoCounter, { x: 27, y: 3 }),
    "27 reports became 3 tickets"
  );
});

test("computeSlaDisplay formats remaining, breached, resolved, and missing values", () => {
  const now = Date.parse("2026-12-16T10:00:00Z");

  const ok = computeSlaDisplay("2026-12-16T12:30:00Z", "open", now, "en");
  assert.equal(ok.breached, false);
  assert.match(ok.label, /2h 30m left/);

  const breached = computeSlaDisplay("2026-12-16T09:15:00Z", "open", now, "en");
  assert.equal(breached.breached, true);
  assert.match(breached.label, /BREACHED/);

  const resolved = computeSlaDisplay("2026-12-16T09:15:00Z", "resolved", now, "en");
  assert.equal(resolved.breached, false);
  assert.equal(resolved.label, "Resolved");

  const missing = computeSlaDisplay("", "open", now, "en");
  assert.equal(missing.missing, true);
  assert.equal(missing.label, "not available");
});

test("API client handles 429 rate limits, citizen submissions, and X-Officer-Key header", async () => {
  assert.equal(getApiBaseUrl("http://localhost:8000/"), "http://localhost:8000");

  // 429 -> "Try again in a minute"
  await assert.rejects(
    () =>
      transcribeAudio({
        audioBlob: new Blob(["audio"], { type: "audio/webm" }),
        baseUrl: "http://localhost:8000",
        fetchImpl: async () => new Response(JSON.stringify({ detail: "429" }), { status: 429 }),
      }),
    (err) => err instanceof ApiError && err.status === 429 && err.message === "Try again in a minute"
  );

  // submitReport sends multipart photo, lat, lng, note, language
  let capturedReportUrl = "";
  let capturedBody = null;
  await submitReport({
    photoFile: new Blob(["img"], { type: "image/jpeg" }),
    lat: 12.97,
    lng: 77.59,
    note: "Open manhole",
    language: "en",
    baseUrl: "http://localhost:8000",
    fetchImpl: async (url, init) => {
      capturedReportUrl = url;
      capturedBody = init.body;
      return new Response(JSON.stringify({ ticket: { id: 1 }, report: { id: 2 } }), { status: 200 });
    },
  });
  assert.equal(capturedReportUrl, "http://localhost:8000/reports");
  assert.equal(capturedBody.get("note"), "Open manhole");

  // Officer calls include X-Officer-Key header
  const seenHeaders = [];
  const fakeOfficerFetch = async (_url, init) => {
    seenHeaders.push(init.headers?.["X-Officer-Key"]);
    return new Response(JSON.stringify([]), { status: 200 });
  };
  await fetchReviewQueue({ baseUrl: "http://localhost:8000", officerKey: "secret-14", fetchImpl: fakeOfficerFetch });
  await patchTicket(1, { status: "assigned", baseUrl: "http://localhost:8000", officerKey: "secret-14", fetchImpl: fakeOfficerFetch });
  await submitReviewDecision(1, { action: "reject", baseUrl: "http://localhost:8000", officerKey: "secret-14", fetchImpl: fakeOfficerFetch });
  await runDemoScenario({ baseUrl: "http://localhost:8000", officerKey: "secret-14", fetchImpl: fakeOfficerFetch });
  assert.deepEqual(seenHeaders, ["secret-14", "secret-14", "secret-14", "secret-14"]);

  // Citizen fetchTickets works cleanly
  const list = await fetchTickets({
    baseUrl: "http://localhost:8000",
    fetchImpl: async () => new Response(JSON.stringify([{ id: 9 }]), { status: 200 }),
  });
  assert.equal(list.length, 1);
});

test("extractCitizenResultFields reads backend decision, reasons, flags, and missing values", () => {
  const sample = extractCitizenResultFields({
    ticket: { id: 12, category: "open_manhole", severity: 5, danger: true, report_count: 3, sla_hours: 4 },
    report: {
      dedupe_decision: "merge",
      fake_flags: [{ code: "NO_EXIF", reason: "No camera EXIF metadata found." }],
    },
    dedupe: { decision: "merge" },
    decision_reasons: ["Merged into ticket #12 (14.2 m, similarity 0.91)."],
  });
  assert.equal(sample.decision, "merge");
  assert.equal(sample.category, "open_manhole");
  assert.equal(sample.severity, 5);
  assert.equal(sample.danger, true);
  assert.equal(sample.reportCount, 3);
  assert.equal(sample.slaHours, 4);
  assert.equal(sample.decisionReasons.length, 1);
  assert.equal(sample.fakeFlags[0].code, "NO_EXIF");

  const empty = extractCitizenResultFields({});
  assert.equal(empty.category, null);
  assert.equal(empty.severity, null);
  assert.deepEqual(empty.decisionReasons, []);
});

test("API client maps network offline and AbortError timeout to expected C8 codes/messages", async () => {
  await assert.rejects(
    () =>
      submitReport({
        photoFile: new Blob(["img"], { type: "image/jpeg" }),
        lat: 12.97,
        lng: 77.59,
        note: "Test",
        baseUrl: "http://localhost:8000",
        fetchImpl: async () => {
          throw new TypeError("Failed to fetch");
        },
      }),
    (err) => err instanceof ApiError && err.code === "OFFLINE"
  );

  await assert.rejects(
    () =>
      submitReport({
        photoFile: new Blob(["img"], { type: "image/jpeg" }),
        lat: 12.97,
        lng: 77.59,
        note: "Test",
        baseUrl: "http://localhost:8000",
        fetchImpl: async () => {
          const e = new Error("Aborted");
          e.name = "AbortError";
          throw e;
        },
      }),
    (err) => err instanceof ApiError && err.code === "TIMEOUT" && err.message === "Try again in a minute"
  );
});

test("getMarkerVisual reserves red strictly for active danger and extracts drawer reasons", () => {
  const dangerPin = getMarkerVisual({ danger: true, severity: 5, status: "open", report_count: 4 });
  assert.equal(dangerPin.color, "#B3261E");
  assert.equal(dangerPin.isDanger, true);
  assert.equal(dangerPin.reportCount, 4);

  const highSevPin = getMarkerVisual({ danger: false, severity: 4, status: "open", report_count: 25 });
  assert.equal(highSevPin.color, "#B45309");
  assert.equal(highSevPin.isDanger, false);

  const resolvedDangerPin = getMarkerVisual({ danger: true, severity: 5, status: "resolved", report_count: 2 });
  assert.equal(resolvedDangerPin.color, "#0B6B5A");
  assert.equal(resolvedDangerPin.isDanger, false);

  const reasons = extractDrawerReasons({
    ai_reason: "Flooded underpass",
    reports: [
      { dedupe_reasons: ["18 m away, similarity 0.91"], ai_reason: "Flooded underpass" },
    ],
  });
  assert.deepEqual(reasons, ["Flooded underpass", "18 m away, similarity 0.91"]);
});

test("verifyOfficerPin and sortPriorityQueue pin danger on top and exclude resolved/rejected", () => {
  assert.equal(verifyOfficerPin("1414", "1414"), true);
  assert.equal(verifyOfficerPin("0000", "1414"), false);
  assert.equal(verifyOfficerPin("1414", ""), false);

  const sorted = sortPriorityQueue([
    { id: 1, status: "open", danger: false, priority_score: 520 },
    { id: 2, status: "resolved", danger: true, priority_score: 1600 },
    { id: 3, status: "open", danger: true, priority_score: 1410 },
    { id: 4, status: "in_progress", danger: false, priority_score: 800 },
    { id: 5, status: "rejected", danger: false, priority_score: 900 },
  ]);
  assert.deepEqual(
    sorted.map((t) => t.id),
    [3, 4, 1]
  );
  assert.equal(getDisplayPriorityScore({}), null);
  assert.equal(getDisplayPriorityScore({ priority_score: 1504.6 }), 1505);
});

test("O5/O6 helpers detect proof needs_review, deduplicate flags, and match candidate ticket ID", () => {
  assert.equal(isProofNeedsReview({ status: "needs_review", needs_review: true }), true);
  assert.equal(isProofNeedsReview({ status: "resolved", needs_review: false }), false);

  const reviewTicket = {
    id: 9,
    review_reason: "Possible duplicate of ticket #4. 31 m apart, similarity 0.62",
    reports: [
      {
        dedupe_reasons: ["31 m apart, same category, similarity 0.62"],
        fake_flags: [
          { code: "NO_EXIF", reason: "No camera EXIF found." },
          { code: "PHOTO_REUSED", reason: "Matches earlier report." },
        ],
      },
      {
        fake_flags: [{ code: "NO_EXIF", reason: "No camera EXIF found." }],
      },
    ],
  };

  assert.equal(extractReviewReasons(reviewTicket).length, 2);
  assert.equal(extractReviewFlags(reviewTicket).length, 2);
  assert.equal(
    guessMergeCandidateId(reviewTicket, [
      { id: 2, status: "open" },
      { id: 4, status: "open" },
      { id: 9, status: "needs_review" },
    ]),
    4
  );
});

test("O7 computeDemoCounts reads real seed response or sums ticket report counts", () => {
  assert.deepEqual(
    computeDemoCounts({ reports_processed: 27, tickets_count: 3 }, []),
    { reports: 27, tickets: 3 }
  );
  assert.deepEqual(
    computeDemoCounts(null, [{ report_count: 25 }, { report_count: 1 }, { report_count: 1 }]),
    { reports: 27, tickets: 3 }
  );
  assert.deepEqual(computeDemoCounts(null, []), { reports: 0, tickets: 0 });
});

test("EN and HI i18n dictionaries have identical key structure", () => {
  const en = getText("en");
  const hi = getText("hi");
  const collectKeys = (obj, prefix = "") =>
    Object.keys(obj)
      .sort()
      .flatMap((k) => {
        const path = prefix ? `${prefix}.${k}` : k;
        return obj[k] && typeof obj[k] === "object" ? collectKeys(obj[k], path) : [path];
      });
  assert.deepEqual(collectKeys(en), collectKeys(hi));
});

test("computeOfficerKpis and filterPriorityQueue compute live counts and filter cleanly", () => {
  const now = Date.parse("2026-12-16T12:00:00Z");
  const tickets = [
    { id: 1, status: "open", category: "open_manhole", danger: true, sla_due: "2026-12-16T11:00:00Z" },
    { id: 2, status: "assigned", category: "pothole", danger: false, sla_due: "2026-12-17T12:00:00Z" },
    { id: 3, status: "resolved", category: "garbage", danger: false, sla_due: "2026-12-16T10:00:00Z" },
  ];
  const reviewQueue = [{ id: 4, status: "needs_review" }];

  assert.equal(isTicketBreached(tickets[0], now), true);
  assert.equal(isTicketBreached(tickets[1], now), false);
  assert.equal(isTicketBreached(tickets[2], now), false);

  assert.deepEqual(computeOfficerKpis(tickets, reviewQueue, now), {
    activeCount: 2,
    dangerCount: 1,
    breachedCount: 1,
    reviewCount: 1,
    resolvedCount: 1,
  });

  const active = sortPriorityQueue(tickets);
  assert.equal(filterPriorityQueue(active, { filterMode: "danger", nowMs: now }).length, 1);
  assert.equal(filterPriorityQueue(active, { filterMode: "breached", nowMs: now }).length, 1);
  assert.deepEqual(
    filterPriorityQueue(active, { query: "pothole", nowMs: now }).map((t) => t.id),
    [2]
  );
  assert.deepEqual(
    filterPriorityQueue(active, { query: "#1", nowMs: now }).map((t) => t.id),
    [1]
  );
});

test("unified login routing and authSession store Citizen and Officer sessions cleanly", () => {
  assert.equal(normalizeRoute("/login"), "/login");
  assert.equal(isLoginRoute("/login"), true);
  assert.equal(isCitizenRoute("/login"), false);
  assert.equal(isOfficerRoute("/login"), false);

  const mem = new Map();
  const mockStore = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  };

  assert.equal(getStoredAuthSession(mockStore), null);
  saveCitizenSession({ name: "Aarav", phone: "9876543210" }, mockStore);
  assert.deepEqual(getStoredAuthSession(mockStore), {
    role: "citizen",
    name: "Aarav",
    phone: "9876543210",
  });

  saveOfficerSession({ adminId: "Ward 14 Officer" }, mockStore);
  assert.deepEqual(getStoredAuthSession(mockStore), {
    role: "officer",
    name: "Ward 14 Officer",
  });

  clearAuthSession(mockStore);
  assert.equal(getStoredAuthSession(mockStore), null);
});
