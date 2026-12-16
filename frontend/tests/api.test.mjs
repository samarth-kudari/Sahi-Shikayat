import test from "node:test";
import assert from "node:assert/strict";
import {
  ApiError,
  extractTicketReasons,
  fetchTicketDetail,
  fetchTickets,
  formatSlaRemaining,
  getApiBaseUrl,
  getSeverityColor,
  normalizeReportResult,
  resolveAssetUrl,
  submitReport,
  transcribeAudio,
} from "../src/api.js";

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
