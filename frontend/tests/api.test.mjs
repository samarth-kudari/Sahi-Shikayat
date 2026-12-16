import test from "node:test";
import assert from "node:assert/strict";
import {
  ApiError,
  getApiBaseUrl,
  normalizeReportResult,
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
