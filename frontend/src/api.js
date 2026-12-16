// API client for Screen 1 (Citizen Issue Reporting).
// Reads VITE_API_BASE_URL from Vite's environment so nothing is hardcoded in components.

const DEFAULT_API_BASE_URL = "http://localhost:8000";
const REQUEST_TIMEOUT_MS = 25000;

export class ApiError extends Error {
  /**
   * Structured error so UI components can distinguish timeouts, 429 rate limits,
   * network failures, and backend HTTP errors without guessing.
   */
  constructor(message, status = 0, code = "HTTP_ERROR") {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export function getApiBaseUrl(overrideBaseUrl) {
  const envUrl =
    typeof import.meta !== "undefined" && import.meta.env
      ? import.meta.env.VITE_API_BASE_URL
      : undefined;
  const raw = (overrideBaseUrl ?? envUrl ?? DEFAULT_API_BASE_URL).trim();
  return raw.replace(/\/+$/, "");
}

async function parseJsonSafely(response) {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

export async function fetchWithTimeout(
  url,
  options = {},
  timeoutMs = REQUEST_TIMEOUT_MS,
  fetchImpl = fetch
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(url, {
      ...options,
      signal: controller.signal,
    });
    const payload = await parseJsonSafely(response);

    if (response.status === 429) {
      throw new ApiError(
        payload.detail ||
          "Server is busy right now (429). Please wait a few seconds and retry.",
        429,
        "RATE_LIMIT"
      );
    }

    if (!response.ok) {
      const detail =
        (typeof payload.detail === "string" && payload.detail) ||
        payload.message ||
        `Request failed with status ${response.status}.`;
      throw new ApiError(detail, response.status, "HTTP_ERROR");
    }

    return payload;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (err && err.name === "AbortError") {
      throw new ApiError(
        "Request timed out. The server took too long to respond.",
        0,
        "TIMEOUT"
      );
    }
    throw new ApiError(
      "Network error: could not reach the backend server.",
      0,
      "NETWORK"
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Send recorded voice note audio to POST /transcribe.
 * Contract assumption to confirm with P1: multipart field "audio" -> { text / transcript }.
 */
export async function transcribeAudio({
  audioBlob,
  filename = "voice-note.webm",
  baseUrl,
  fetchImpl = fetch,
}) {
  if (!audioBlob) {
    throw new ApiError("No audio recording to transcribe.", 400, "VALIDATION");
  }

  const formData = new FormData();
  formData.append("audio", audioBlob, filename);

  const data = await fetchWithTimeout(
    `${getApiBaseUrl(baseUrl)}/transcribe`,
    { method: "POST", body: formData },
    REQUEST_TIMEOUT_MS,
    fetchImpl
  );

  const text = (data.text ?? data.transcript ?? data.note ?? "").trim();
  if (!text) {
    throw new ApiError(
      "Transcription returned empty text. Please type your note or retry.",
      200,
      "EMPTY_TRANSCRIPT"
    );
  }

  return {
    text,
    language: data.language ?? null,
  };
}

/**
 * Normalize POST /reports response into the fields required by the ResultCard.
 * Supports both P1's nested pipeline response ({ ticket, report, photo_check, classification, dedupe })
 * and flat payloads.
 */
export function normalizeReportResult(data) {
  if (!data || typeof data !== "object") {
    throw new ApiError("Invalid response received from server.", 500, "BAD_RESPONSE");
  }

  const ticket = data.ticket && typeof data.ticket === "object" ? data.ticket : {};
  const classification =
    data.classification && typeof data.classification === "object" ? data.classification : {};
  const dedupe = data.dedupe && typeof data.dedupe === "object" ? data.dedupe : {};
  const photoCheck =
    data.photo_check && typeof data.photo_check === "object" ? data.photo_check : {};

  const category = String(
    ticket.category ?? classification.category ?? data.category ?? "unclear"
  );
  const rawDanger = ticket.danger ?? classification.danger ?? data.danger;
  const danger =
    typeof rawDanger === "boolean"
      ? rawDanger
      : category === "open_manhole" || category === "live_wire";

  const rawReasons = [];
  const candidates = [
    dedupe.reasons,
    data.reasons,
    data.decision_reasons,
    classification.reason,
    ticket.ai_reason,
    ticket.review_reason,
    data.reason,
    data.classification_reason,
    data.dedupe_reasons,
  ];
  for (const entry of candidates) {
    if (Array.isArray(entry)) {
      for (const item of entry) {
        if (typeof item === "string" && item.trim()) rawReasons.push(item.trim());
      }
    } else if (typeof entry === "string" && entry.trim()) {
      rawReasons.push(entry.trim());
    }
  }

  // Normalize photo_check.flags entries into { code, reason } objects.
  const rawFlags = Array.isArray(photoCheck.flags)
    ? photoCheck.flags
    : Array.isArray(data.flags)
      ? data.flags
      : [];
  const flags = rawFlags
    .map((flag) => {
      if (typeof flag === "string") return { code: flag, reason: "" };
      if (flag && typeof flag === "object") {
        return {
          code: String(flag.code ?? "FLAG"),
          reason: String(flag.reason ?? ""),
        };
      }
      return null;
    })
    .filter(Boolean);

  for (const flag of flags) {
    if (flag.reason) rawReasons.push(`${flag.code}: ${flag.reason}`);
  }

  // Deduplicate reasons while preserving order.
  const reasons = [...new Set(rawReasons)];

  const rawSeverity = ticket.severity ?? classification.severity ?? data.severity;
  const rawReportCount = ticket.report_count ?? data.report_count;
  const rawScore = photoCheck.score ?? data.photo_score ?? data.score;

  return {
    ticketId: ticket.id ?? data.ticket_id ?? data.id ?? "N/A",
    category,
    severity: Number.isFinite(Number(rawSeverity)) ? Number(rawSeverity) : null,
    danger,
    reportCount: Number.isFinite(Number(rawReportCount)) ? Number(rawReportCount) : 1,
    decision: dedupe.decision ?? data.decision ?? null,
    reasons,
    flags,
    photoScore: typeof rawScore === "number" ? rawScore : null,
    slaHours: ticket.sla_hours ?? data.sla_hours ?? null,
  };
}

/**
 * Submit a citizen report (photo + GPS + note) to POST /reports.
 * Contract assumption to confirm with P1: multipart fields "photo", "lat", "lng", "note".
 */
export async function submitReport({
  photoFile,
  lat,
  lng,
  note,
  baseUrl,
  fetchImpl = fetch,
}) {
  if (!photoFile) {
    throw new ApiError("Please take or choose a photo first.", 400, "VALIDATION");
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw new ApiError(
      "Valid GPS coordinates are required before submitting.",
      400,
      "VALIDATION"
    );
  }

  const formData = new FormData();
  formData.append("photo", photoFile);
  formData.append("lat", String(lat));
  formData.append("lng", String(lng));
  formData.append("note", (note ?? "").trim());

  const data = await fetchWithTimeout(
    `${getApiBaseUrl(baseUrl)}/reports`,
    { method: "POST", body: formData },
    REQUEST_TIMEOUT_MS,
    fetchImpl
  );

  return normalizeReportResult(data);
}
