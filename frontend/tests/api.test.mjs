import test from "node:test";
import assert from "node:assert/strict";
import {
  ApiError,
  computeAnalytics,
  computeDedupStats,
  computeSlaBuckets,
  computeWardBreakdown,
  extractFakeFlags,
  extractSeedStats,
  extractTicketReasons,
  fetchReviewQueue,
  fetchTicketDetail,
  fetchTickets,
  formatSlaRemaining,
  getApiBaseUrl,
  getSeverityColor,
  getTimelineStage,
  normalizeReportResult,
  resolveAssetUrl,
  runDemoScenario,
  sortTicketsForDashboard,
  submitReport,
  submitReviewDecision,
  transcribeAudio,
  updateTicketStatus,
} from "../src/api.js";
import { formatTemplate, getText } from "../src/i18n.js";

test("getApiBaseUrl strips trailing slashes", () => {
  assert.equal(getApiBaseUrl("https://api.example.com///"), "https://api.example.com");
});

test("normalizeReportResult handles nested P1 pipeline payload and flag objects", () => {
  const normalized = normalizeReportResult({
    ticket: {
      id: 42,
      category: "open_manhole",
      severity: 5,
      danger: true,
      report_count: 3,
      sla_hours: 4,
      ai_reason: "Exposed manhole in carriageway",
    },
    photo_check: {
      score: 65,
      flags: [{ code: "NO_EXIF", reason: "Image has no EXIF metadata." }],
    },
    classification: {
      category: "open_manhole",
      severity: 5,
      danger: true,
      reason: "Exposed manhole in carriageway",
    },
    dedupe: {
      decision: "merge",
      ticket_id: 42,
      reasons: ["Within 12m of ticket #42", "Same category open_manhole"],
    },
  });

  assert.equal(normalized.ticketId, 42);
  assert.equal(normalized.category, "open_manhole");
  assert.equal(normalized.severity, 5);
  assert.equal(normalized.danger, true);
  assert.equal(normalized.reportCount, 3);
  assert.equal(normalized.decision, "merge");
  assert.equal(normalized.slaHours, 4);
  assert.equal(normalized.photoScore, 65);
  assert.deepEqual(normalized.flags, [
    { code: "NO_EXIF", reason: "Image has no EXIF metadata." },
  ]);
  assert.deepEqual(normalized.reasons, [
    "Within 12m of ticket #42",
    "Same category open_manhole",
    "Exposed manhole in carriageway",
    "NO_EXIF: Image has no EXIF metadata.",
  ]);
});

test("submitReport sends multipart form data and parses result", async () => {
  let capturedUrl = "";
  let capturedMethod = "";
  let capturedBody = null;

  const mockFetch = async (url, options) => {
    capturedUrl = url;
    capturedMethod = options.method;
    capturedBody = options.body;
    return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          ticket_id: 101,
          category: "pothole",
          severity: 3,
          danger: false,
          report_count: 1,
          decision: "new",
          reasons: ["No nearby open pothole within 50m"],
        }),
    };
  };

  const photoFile = new Blob(["fake-jpeg"], { type: "image/jpeg" });
  const result = await submitReport({
    photoFile,
    lat: 12.9716,
    lng: 77.5946,
    note: "Deep pothole near signal",
    baseUrl: "http://localhost:8000/",
    fetchImpl: mockFetch,
  });

  assert.equal(capturedUrl, "http://localhost:8000/reports");
  assert.equal(capturedMethod, "POST");
  assert.equal(capturedBody.get("lat"), "12.9716");
  assert.equal(capturedBody.get("lng"), "77.5946");
  assert.equal(capturedBody.get("note"), "Deep pothole near signal");
  assert.equal(result.ticketId, 101);
  assert.equal(result.danger, false);
});

test("transcribeAudio maps 429 rate limit to ApiError", async () => {
  const mockFetch = async () => ({
    ok: false,
    status: 429,
    text: async () => JSON.stringify({ detail: "Rate limit exceeded" }),
  });

  await assert.rejects(
    () =>
      transcribeAudio({
        audioBlob: new Blob(["audio"], { type: "audio/webm" }),
        baseUrl: "http://localhost:8000",
        fetchImpl: mockFetch,
      }),
    (err) => err instanceof ApiError && err.status === 429 && err.code === "RATE_LIMIT"
  );
});

test("submitReport maps network errors cleanly", async () => {
  const mockFetch = async () => {
    throw new TypeError("Failed to fetch");
  };

  await assert.rejects(
    () =>
      submitReport({
        photoFile: new Blob(["img"], { type: "image/jpeg" }),
        lat: 12.9,
        lng: 77.5,
        note: "",
        baseUrl: "http://localhost:8000",
        fetchImpl: mockFetch,
      }),
    (err) => err instanceof ApiError && err.code === "NETWORK"
  );
});

test("resolveAssetUrl prefixes API base URL for relative upload paths", () => {
  assert.equal(
    resolveAssetUrl("/uploads/abc.jpg", "http://localhost:8000/"),
    "http://localhost:8000/uploads/abc.jpg"
  );
  assert.equal(
    resolveAssetUrl("https://cdn.example.com/a.jpg", "http://localhost:8000"),
    "https://cdn.example.com/a.jpg"
  );
  assert.equal(resolveAssetUrl(null, "http://localhost:8000"), "");
});

test("formatSlaRemaining formats remaining, overdue, and resolved tickets", () => {
  const now = Date.parse("2026-12-16T10:00:00Z");
  assert.deepEqual(
    formatSlaRemaining("2026-12-16T13:30:00Z", "open", now),
    { label: "3h 30m left", overdue: false }
  );
  assert.deepEqual(
    formatSlaRemaining("2026-12-16T08:15:00Z", "open", now),
    { label: "Overdue by 1h 45m", overdue: true }
  );
  assert.deepEqual(
    formatSlaRemaining("2026-12-16T08:15:00Z", "resolved", now),
    { label: "Resolved", overdue: false }
  );
});

test("getSeverityColor maps severity levels and resolved status", () => {
  assert.equal(getSeverityColor(5, "open"), "#dc2626");
  assert.equal(getSeverityColor(3, "open"), "#d97706");
  assert.equal(getSeverityColor(5, "resolved"), "#16a34a");
});

test("extractTicketReasons collects ticket and linked report reasons without duplicates", () => {
  const reasons = extractTicketReasons({
    ai_reason: "Open manhole near bus stop",
    review_reason: "",
    reports: [
      {
        dedupe_reasons: ["merged: 12 m, same category (open_manhole), similarity 0.90"],
        ai_reason: "Open manhole near bus stop",
        fake_flags: [{ code: "NO_EXIF", reason: "Missing EXIF metadata." }],
      },
    ],
  });

  assert.deepEqual(reasons, [
    "Open manhole near bus stop",
    "merged: 12 m, same category (open_manhole), similarity 0.90",
    "NO_EXIF: Missing EXIF metadata.",
  ]);
});

test("fetchTickets and fetchTicketDetail call expected endpoints", async () => {
  const calls = [];
  const mockFetch = async (url) => {
    calls.push(url);
    if (url.endsWith("/tickets/7")) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ id: 7, category: "pothole", reports: [] }),
      };
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify([{ id: 7, category: "pothole", report_count: 2 }]),
    };
  };

  const list = await fetchTickets({
    danger: true,
    baseUrl: "http://localhost:8000",
    fetchImpl: mockFetch,
  });
  const detail = await fetchTicketDetail(7, {
    baseUrl: "http://localhost:8000",
    fetchImpl: mockFetch,
  });

  assert.equal(calls[0], "http://localhost:8000/tickets?danger=true");
  assert.equal(calls[1], "http://localhost:8000/tickets/7");
  assert.equal(list.length, 1);
  assert.equal(detail.id, 7);
});

test("sortTicketsForDashboard pins active danger tickets on top then sorts by priority_score", () => {
  const sorted = sortTicketsForDashboard([
    { id: 1, danger: false, status: "open", priority_score: 900 },
    { id: 2, danger: true, status: "resolved", priority_score: 1500 },
    { id: 3, danger: true, status: "open", priority_score: 1100 },
    { id: 4, danger: false, status: "in_progress", priority: 500 },
  ]);

  assert.deepEqual(
    sorted.map((t) => t.id),
    [3, 2, 1, 4]
  );
});

test("extractFakeFlags deduplicates flags across linked reports", () => {
  const flags = extractFakeFlags({
    reports: [
      {
        fake_flags: [
          { code: "NO_EXIF", reason: "Missing EXIF metadata." },
          { code: "PHOTO_REUSED", reason: "Matches earlier photo." },
        ],
      },
      {
        fake_flags: [{ code: "NO_EXIF", reason: "Missing EXIF metadata." }],
      },
    ],
  });

  assert.deepEqual(flags, [
    { code: "NO_EXIF", reason: "Missing EXIF metadata." },
    { code: "PHOTO_REUSED", reason: "Matches earlier photo." },
  ]);
});

test("updateTicketStatus sends JSON or multipart formData when afterPhotoFile is provided", async () => {
  const requests = [];
  const mockFetch = async (url, options) => {
    requests.push({ url, method: options.method, body: options.body, headers: options.headers });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ id: 5, status: "resolved" }),
    };
  };

  await updateTicketStatus(5, {
    status: "in_progress",
    baseUrl: "http://localhost:8000",
    fetchImpl: mockFetch,
  });
  assert.equal(requests[0].method, "PATCH");
  assert.equal(requests[0].headers["Content-Type"], "application/json");
  assert.equal(requests[0].body, JSON.stringify({ status: "in_progress" }));

  const photo = new Blob(["after"], { type: "image/jpeg" });
  await updateTicketStatus(5, {
    status: "resolved",
    resolutionNote: "Fixed manhole",
    afterPhotoFile: photo,
    baseUrl: "http://localhost:8000",
    fetchImpl: mockFetch,
  });
  assert.equal(requests[1].method, "PATCH");
  assert.equal(requests[1].body.get("status"), "resolved");
  assert.equal(requests[1].body.get("resolution_note"), "Fixed manhole");
  assert.ok(requests[1].body.get("after_photo"));
});

test("fetchReviewQueue and submitReviewDecision call review endpoints", async () => {
  const calls = [];
  const mockFetch = async (url, options) => {
    calls.push({ url, method: options.method, body: options.body });
    if (options.method === "GET") {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([{ id: 9, status: "needs_review" }]),
      };
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ action: "approved" }),
    };
  };

  const queue = await fetchReviewQueue({
    baseUrl: "http://localhost:8000",
    fetchImpl: mockFetch,
  });
  await submitReviewDecision(9, {
    action: "split",
    note: "Separate pothole",
    baseUrl: "http://localhost:8000",
    fetchImpl: mockFetch,
  });

  assert.equal(queue.length, 1);
  assert.equal(calls[0].url, "http://localhost:8000/review-queue");
  assert.equal(calls[1].url, "http://localhost:8000/review/9");
  assert.equal(calls[1].method, "POST");
  assert.equal(calls[1].body, JSON.stringify({ action: "split", note: "Separate pothole" }));
});

test("runDemoScenario posts to /seed/scenario and computeDedupStats aggregates report counts", async () => {
  let calledUrl = "";
  let calledMethod = "";
  const mockFetch = async (url, options) => {
    calledUrl = url;
    calledMethod = options.method;
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ reports_created: 27, tickets_created: 3 }),
    };
  };

  const res = await runDemoScenario({
    baseUrl: "http://localhost:8000",
    fetchImpl: mockFetch,
  });
  assert.equal(calledUrl, "http://localhost:8000/seed/scenario");
  assert.equal(calledMethod, "POST");
  assert.equal(res.reports_created, 27);

  assert.deepEqual(
    computeDedupStats([{ report_count: 25 }, { report_count: 1 }, { report_count: 1 }]),
    { totalReports: 27, totalTickets: 3 }
  );
  assert.deepEqual(computeDedupStats([]), { totalReports: 0, totalTickets: 0 });
});

test("i18n returns both English and Hindi strings and formats demo counter", () => {
  const en = getText("en");
  const hi = getText("hi");
  assert.equal(
    formatTemplate(en.demoCounter, { reports: 25, tickets: 1 }),
    "25 reports became 1 tickets"
  );
  assert.equal(
    formatTemplate(hi.demoCounter, { reports: 25, tickets: 1 }),
    "25 शिकायतें → 1 टिकट बने"
  );
  assert.equal(
    formatSlaRemaining("2026-12-16T13:30:00Z", "open", Date.parse("2026-12-16T10:00:00Z"), "hi").label,
    "3h 30m शेष"
  );
  const kn = getText("kn");
  assert.ok(kn.home.heroTitle.length > 0);
  assert.equal(
    formatSlaRemaining("2026-12-16T13:30:00Z", "open", Date.parse("2026-12-16T10:00:00Z"), "kn").label,
    "3h 30m ಬಾಕಿ"
  );
});

test("computeAnalytics derives real KPI, duplicate reduction, and SLA compliance metrics", () => {
  const now = Date.parse("2026-12-16T10:00:00Z");
  const stats = computeAnalytics(
    [
      {
        id: 1,
        category: "waterlogging",
        severity: 4,
        danger: false,
        status: "open",
        report_count: 25,
        sla_deadline: "2026-12-16T15:00:00Z",
      },
      {
        id: 2,
        category: "open_manhole",
        severity: 5,
        danger: true,
        status: "open",
        report_count: 1,
        sla_deadline: "2026-12-16T09:00:00Z", // overdue
      },
      {
        id: 3,
        category: "pothole",
        severity: 2,
        danger: false,
        status: "resolved",
        report_count: 1,
        sla_deadline: "2026-12-15T09:00:00Z",
      },
    ],
    now
  );

  assert.equal(stats.totalReports, 27);
  assert.equal(stats.totalTickets, 3);
  assert.equal(stats.activeUnique, 2);
  assert.equal(stats.criticalCount, 1);
  assert.equal(stats.duplicatesMerged, 24);
  assert.equal(stats.resolvedCount, 1);
  assert.equal(stats.duplicateReductionPct, 89);
  assert.equal(stats.slaCompliancePct, 67);
});

test("getTimelineStage maps ticket statuses to 5-step progress index", () => {
  assert.equal(getTimelineStage({ status: "open", needs_review: false }), 0);
  assert.equal(getTimelineStage({ status: "needs_review", needs_review: true }), 1);
  assert.equal(getTimelineStage({ status: "assigned" }), 2);
  assert.equal(getTimelineStage({ status: "in_progress" }), 3);
  assert.equal(getTimelineStage({ status: "resolved" }), 4);
});

test("computeSlaBuckets and computeWardBreakdown summarize active urgency and wards", () => {
  const now = Date.parse("2026-12-16T10:00:00Z");
  const buckets = computeSlaBuckets(
    [
      { status: "open", sla_deadline: "2026-12-16T09:00:00Z" }, // overdue
      { status: "open", sla_deadline: "2026-12-16T11:30:00Z" }, // <2h
      { status: "in_progress", sla_deadline: "2026-12-16T14:00:00Z" }, // 2-6h
      { status: "open", sla_deadline: "2026-12-17T12:00:00Z" }, // >6h
      { status: "resolved", sla_deadline: "2026-12-16T08:00:00Z" }, // excluded
    ],
    now
  );
  assert.deepEqual(buckets, {
    withinSla: 1,
    twoToSixH: 1,
    underTwoH: 1,
    overdue: 1,
    totalActive: 4,
  });

  const wards = computeWardBreakdown([
    { ward: "Indiranagar" },
    { ward: "Indiranagar" },
    { ward: "Domlur" },
  ]);
  assert.deepEqual(wards, [
    { ward: "Indiranagar", count: 2 },
    { ward: "Domlur", count: 1 },
  ]);
});

test("extractSeedStats handles P1 reports_processed/tickets_count and tickets array", () => {
  assert.deepEqual(
    extractSeedStats({ reports_processed: 27, tickets_count: 3, status: "ok" }),
    { totalReports: 27, totalTickets: 3 }
  );
  assert.deepEqual(
    extractSeedStats({ tickets: [{ report_count: 25 }, { report_count: 2 }] }),
    { totalReports: 27, totalTickets: 2 }
  );
  assert.equal(extractSeedStats(null), null);
});

test("submitReport forwards selected language to POST /reports", async () => {
  let capturedLang = "";
  const mockFetch = async (_url, options) => {
    capturedLang = options.body.get("language");
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ticket: { id: 1, category: "pothole", severity: 3 } }),
    };
  };

  await submitReport({
    photoFile: new Blob(["img"], { type: "image/jpeg" }),
    lat: 12.97,
    lng: 77.59,
    note: "ಗುಂಡಿ",
    language: "kn",
    baseUrl: "http://localhost:8000",
    fetchImpl: mockFetch,
  });
  assert.equal(capturedLang, "kn");
});
