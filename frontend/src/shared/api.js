// Shared API client using ONLY the endpoints defined in SPEC.md.
// Never recomputes classification, danger, dedupe, fake-photo score, priority_score, or SLA.

const DEFAULT_API_BASE_URL = "http://localhost:8000";
const REQUEST_TIMEOUT_MS = 25000;

export class ApiError extends Error {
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

export function getOfficerPin(overridePin) {
  const envPin =
    typeof import.meta !== "undefined" && import.meta.env
      ? import.meta.env.VITE_OFFICER_PIN
      : undefined;
  return String(overridePin ?? envPin ?? "").trim();
}

export function getOfficerKey(overrideKey) {
  const envKey =
    typeof import.meta !== "undefined" && import.meta.env
      ? import.meta.env.VITE_OFFICER_KEY
      : undefined;
  return String(overrideKey ?? envKey ?? "").trim();
}

export function resolveAssetUrl(pathOrUrl, baseUrl) {
  const raw = String(pathOrUrl ?? "").trim();
  if (!raw) return "";
  if (/^(https?:|data:|blob:)/i.test(raw)) return raw;
  const normalized = raw.startsWith("/") ? raw : `/${raw}`;
  return `${getApiBaseUrl(baseUrl)}${normalized}`;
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
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    throw new ApiError("Offline", 0, "OFFLINE");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(url, {
      ...options,
      signal: controller.signal,
    });
    const payload = await parseJsonSafely(response);

    if (response.status === 429) {
      throw new ApiError("Try again in a minute", 429, "RATE_LIMIT");
    }

    if (response.status === 401 || response.status === 403) {
      throw new ApiError(
        payload.detail || "Officer key rejected by server.",
        response.status,
        "UNAUTHORIZED"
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
      throw new ApiError("Try again in a minute", 0, "TIMEOUT");
    }
    throw new ApiError("Network error", 0, "OFFLINE");
  } finally {
    clearTimeout(timer);
  }
}

function buildOfficerHeaders(extraHeaders = {}, officerKeyOverride) {
  const headers = { ...extraHeaders };
  const key = getOfficerKey(officerKeyOverride);
  if (key) {
    headers["X-Officer-Key"] = key;
  }
  return headers;
}

// --- Citizen + Shared Read Calls ---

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
  const text = String(data.transcript ?? data.text ?? "").trim();
  if (!text) {
    throw new ApiError("Could not transcribe, please type", 200, "EMPTY_TRANSCRIPT");
  }
  return {
    transcript: text,
    language: data.language ?? null,
  };
}

export async function submitReport({
  photoFile,
  lat,
  lng,
  note,
  language = "en",
  baseUrl,
  fetchImpl = fetch,
}) {
  if (!photoFile) {
    throw new ApiError("Missing photo", 400, "VALIDATION");
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw new ApiError("Missing GPS coordinates", 400, "VALIDATION");
  }
  const formData = new FormData();
  formData.append("photo", photoFile);
  formData.append("lat", String(lat));
  formData.append("lng", String(lng));
  formData.append("note", String(note ?? "").trim());
  formData.append("language", String(language || "en"));

  return fetchWithTimeout(
    `${getApiBaseUrl(baseUrl)}/reports`,
    { method: "POST", body: formData },
    REQUEST_TIMEOUT_MS,
    fetchImpl
  );
}

export async function fetchTickets({ status, category, danger, baseUrl, fetchImpl = fetch } = {}) {
  const params = new URLSearchParams();
  if (status) params.set("status", status);
  if (category) params.set("category", category);
  if (typeof danger === "boolean") params.set("danger", String(danger));
  const qs = params.toString();
  const url = `${getApiBaseUrl(baseUrl)}/tickets${qs ? `?${qs}` : ""}`;
  const data = await fetchWithTimeout(url, { method: "GET" }, REQUEST_TIMEOUT_MS, fetchImpl);
  return Array.isArray(data) ? data : [];
}

export async function fetchTicketDetail(ticketId, { baseUrl, fetchImpl = fetch } = {}) {
  return fetchWithTimeout(
    `${getApiBaseUrl(baseUrl)}/tickets/${ticketId}`,
    { method: "GET" },
    REQUEST_TIMEOUT_MS,
    fetchImpl
  );
}

// --- Officer-Only Calls (send X-Officer-Key header) ---

export async function fetchReviewQueue({ baseUrl, officerKey, fetchImpl = fetch } = {}) {
  const data = await fetchWithTimeout(
    `${getApiBaseUrl(baseUrl)}/review-queue`,
    { method: "GET", headers: buildOfficerHeaders({}, officerKey) },
    REQUEST_TIMEOUT_MS,
    fetchImpl
  );
  return Array.isArray(data) ? data : [];
}

export async function patchTicket(
  ticketId,
  { status, resolutionNote, afterPhotoFile, baseUrl, officerKey, fetchImpl = fetch }
) {
  if (afterPhotoFile) {
    const formData = new FormData();
    if (status) formData.append("status", status);
    if (resolutionNote !== undefined) formData.append("resolution_note", String(resolutionNote));
    formData.append("after_photo", afterPhotoFile);
    return fetchWithTimeout(
      `${getApiBaseUrl(baseUrl)}/tickets/${ticketId}`,
      {
        method: "PATCH",
        headers: buildOfficerHeaders({}, officerKey),
        body: formData,
      },
      REQUEST_TIMEOUT_MS,
      fetchImpl
    );
  }

  const payload = {};
  if (status) payload.status = status;
  if (resolutionNote !== undefined) payload.resolution_note = String(resolutionNote);

  return fetchWithTimeout(
    `${getApiBaseUrl(baseUrl)}/tickets/${ticketId}`,
    {
      method: "PATCH",
      headers: buildOfficerHeaders({ "Content-Type": "application/json" }, officerKey),
      body: JSON.stringify(payload),
    },
    REQUEST_TIMEOUT_MS,
    fetchImpl
  );
}

export async function submitReviewDecision(
  ticketId,
  { action, targetTicketId, note, baseUrl, officerKey, fetchImpl = fetch }
) {
  const payload = { action };
  if (targetTicketId != null) payload.target_ticket_id = targetTicketId;
  if (note) payload.note = note;
  return fetchWithTimeout(
    `${getApiBaseUrl(baseUrl)}/review/${ticketId}`,
    {
      method: "POST",
      headers: buildOfficerHeaders({ "Content-Type": "application/json" }, officerKey),
      body: JSON.stringify(payload),
    },
    REQUEST_TIMEOUT_MS,
    fetchImpl
  );
}

export async function runDemoScenario({ baseUrl, officerKey, fetchImpl = fetch } = {}) {
  return fetchWithTimeout(
    `${getApiBaseUrl(baseUrl)}/seed/scenario`,
    { method: "POST", headers: buildOfficerHeaders({}, officerKey) },
    REQUEST_TIMEOUT_MS,
    fetchImpl
  );
}
