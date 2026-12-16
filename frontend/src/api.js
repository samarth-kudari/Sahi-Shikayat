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
  language = "en",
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
  formData.append("language", language || "en");

  const data = await fetchWithTimeout(
    `${getApiBaseUrl(baseUrl)}/reports`,
    { method: "POST", body: formData },
    REQUEST_TIMEOUT_MS,
    fetchImpl
  );

  return normalizeReportResult(data);
}

export function resolveAssetUrl(pathOrUrl, baseUrl) {
  const raw = String(pathOrUrl ?? "").trim();
  if (!raw) return "";
  if (/^(https?:|data:|blob:)/i.test(raw)) return raw;
  const normalizedPath = raw.startsWith("/") ? raw : `/${raw}`;
  return `${getApiBaseUrl(baseUrl)}${normalizedPath}`;
}

export function getSeverityColor(severity, status) {
  if (status === "resolved") return "#16a34a";
  const sev = Number(severity);
  if (sev >= 5) return "#dc2626";
  if (sev === 4) return "#ea580c";
  if (sev === 3) return "#d97706";
  if (sev === 2) return "#2563eb";
  return "#0d9488";
}

function formatDurationMinutes(totalMinutes) {
  const mins = Math.max(0, Math.round(totalMinutes));
  const days = Math.floor(mins / 1440);
  const hours = Math.floor((mins % 1440) / 60);
  const remMins = mins % 60;
  if (days >= 1) return `${days}d ${hours}h`;
  if (hours >= 1) return `${hours}h ${remMins}m`;
  return `${remMins}m`;
}

/**
 * Compute human-readable SLA countdown or overdue text from ticket.sla_deadline.
 */
export function formatSlaRemaining(slaDeadlineIso, status, nowMs = Date.now(), lang = "en") {
  const isHi = lang === "hi";
  const isKn = lang === "kn";
  if (status === "resolved") {
    return {
      label: isHi ? "सुलझाया गया" : isKn ? "ಪರಿಹರಿಸಲಾಗಿದೆ" : "Resolved",
      overdue: false,
    };
  }
  const deadlineMs = Date.parse(slaDeadlineIso || "");
  if (!Number.isFinite(deadlineMs)) {
    return {
      label: isHi ? "SLA उपलब्ध नहीं" : isKn ? "SLA ಲಭ್ಯವಿಲ್ಲ" : "SLA unavailable",
      overdue: false,
    };
  }
  const diffMs = deadlineMs - nowMs;
  const formatted = formatDurationMinutes(Math.abs(diffMs) / 60000);
  if (diffMs <= 0) {
    return {
      label: isHi
        ? `${formatted} से अधिक समय`
        : isKn
          ? `${formatted} ಮೀರಿದೆ`
          : `Overdue by ${formatted}`,
      overdue: true,
    };
  }
  return {
    label: isHi ? `${formatted} शेष` : isKn ? `${formatted} ಬಾಕಿ` : `${formatted} left`,
    overdue: false,
  };
}

/**
 * Gather deduplicated plain-English decision reasons & soft photo flags for a ticket drawer.
 */
export function extractTicketReasons(ticket) {
  if (!ticket || typeof ticket !== "object") return [];
  const reasons = [];

  for (const field of [ticket.ai_reason, ticket.review_reason, ticket.resolution_note]) {
    if (typeof field === "string" && field.trim()) {
      reasons.push(field.trim());
    }
  }

  if (Array.isArray(ticket.reports)) {
    for (const report of ticket.reports) {
      if (!report || typeof report !== "object") continue;
      if (Array.isArray(report.dedupe_reasons)) {
        for (const r of report.dedupe_reasons) {
          if (typeof r === "string" && r.trim()) reasons.push(r.trim());
        }
      }
      if (typeof report.ai_reason === "string" && report.ai_reason.trim()) {
        reasons.push(report.ai_reason.trim());
      }
      if (Array.isArray(report.fake_flags)) {
        for (const flag of report.fake_flags) {
          if (flag && typeof flag === "object" && flag.reason) {
            reasons.push(`${flag.code || "FLAG"}: ${flag.reason}`);
          }
        }
      }
    }
  }

  return [...new Set(reasons)];
}

export async function fetchTickets({
  status,
  category,
  danger,
  baseUrl,
  fetchImpl = fetch,
} = {}) {
  const params = new URLSearchParams();
  if (status) params.set("status", status);
  if (category) params.set("category", category);
  if (typeof danger === "boolean") params.set("danger", String(danger));

  const qs = params.toString();
  const url = `${getApiBaseUrl(baseUrl)}/tickets${qs ? `?${qs}` : ""}`;
  const data = await fetchWithTimeout(url, { method: "GET" }, REQUEST_TIMEOUT_MS, fetchImpl);
  if (!Array.isArray(data)) {
    throw new ApiError("Unexpected ticket list format from server.", 500, "BAD_RESPONSE");
  }
  return data;
}

export async function fetchTicketDetail(ticketId, { baseUrl, fetchImpl = fetch } = {}) {
  const data = await fetchWithTimeout(
    `${getApiBaseUrl(baseUrl)}/tickets/${ticketId}`,
    { method: "GET" },
    REQUEST_TIMEOUT_MS,
    fetchImpl
  );
  if (!data || typeof data !== "object") {
    throw new ApiError("Unexpected ticket detail format from server.", 500, "BAD_RESPONSE");
  }
  return data;
}

/**
 * Sort tickets for the Officer Dashboard:
 * 1) Active danger tickets pinned on top
 * 2) Higher priority_score / priority first
 * 3) Higher report_count as tie-breaker
 */
export function sortTicketsForDashboard(tickets) {
  if (!Array.isArray(tickets)) return [];
  return [...tickets].sort((a, b) => {
    const aPinnedDanger = Boolean(a?.danger) && a?.status !== "resolved" && a?.status !== "rejected";
    const bPinnedDanger = Boolean(b?.danger) && b?.status !== "resolved" && b?.status !== "rejected";
    if (aPinnedDanger !== bPinnedDanger) return bPinnedDanger ? 1 : -1;

    const aPriority = Number(a?.priority_score ?? a?.priority ?? 0);
    const bPriority = Number(b?.priority_score ?? b?.priority ?? 0);
    if (bPriority !== aPriority) return bPriority - aPriority;

    return Number(b?.report_count ?? 1) - Number(a?.report_count ?? 1);
  });
}

/**
 * Extract deduplicated fake-photo flags [{ code, reason }] from a ticket and its linked reports.
 */
export function extractFakeFlags(ticket) {
  if (!ticket || typeof ticket !== "object") return [];
  const seen = new Set();
  const flags = [];

  const pushFlag = (item) => {
    if (!item) return;
    const code = String(typeof item === "string" ? item : item.code || "FLAG");
    const reason = String(typeof item === "object" ? item.reason || "" : "").trim();
    const key = `${code}::${reason}`;
    if (seen.has(key)) return;
    seen.add(key);
    flags.push({ code, reason: reason || code });
  };

  if (Array.isArray(ticket.fake_flags)) {
    ticket.fake_flags.forEach(pushFlag);
  }
  if (Array.isArray(ticket.reports)) {
    for (const report of ticket.reports) {
      if (report && Array.isArray(report.fake_flags)) {
        report.fake_flags.forEach(pushFlag);
      }
    }
  }
  return flags;
}

/**
 * Update ticket status (and optional after_photo / resolution_note) via PATCH /tickets/{id}.
 * Uses multipart/form-data when an after_photo file is supplied, JSON otherwise.
 */
export async function updateTicketStatus(
  ticketId,
  { status, resolutionNote, afterPhotoFile, baseUrl, fetchImpl = fetch }
) {
  const url = `${getApiBaseUrl(baseUrl)}/tickets/${ticketId}`;

  if (afterPhotoFile) {
    const formData = new FormData();
    if (status) formData.append("status", status);
    if (resolutionNote !== undefined) formData.append("resolution_note", resolutionNote);
    formData.append("after_photo", afterPhotoFile);
    return fetchWithTimeout(url, { method: "PATCH", body: formData }, REQUEST_TIMEOUT_MS, fetchImpl);
  }

  const body = {};
  if (status) body.status = status;
  if (resolutionNote !== undefined) body.resolution_note = resolutionNote;

  return fetchWithTimeout(
    url,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    REQUEST_TIMEOUT_MS,
    fetchImpl
  );
}

export async function fetchReviewQueue({ baseUrl, fetchImpl = fetch } = {}) {
  const data = await fetchWithTimeout(
    `${getApiBaseUrl(baseUrl)}/review-queue`,
    { method: "GET" },
    REQUEST_TIMEOUT_MS,
    fetchImpl
  );
  if (!Array.isArray(data)) {
    throw new ApiError("Unexpected review queue format from server.", 500, "BAD_RESPONSE");
  }
  return data;
}

/**
 * Submit an officer review decision (approve | split | reject | merge) to POST /review/{ticket_id}.
 */
export async function submitReviewDecision(
  ticketId,
  { action, note = "", targetTicketId, baseUrl, fetchImpl = fetch }
) {
  const payload = { action, note };
  if (targetTicketId != null) payload.target_ticket_id = targetTicketId;

  return fetchWithTimeout(
    `${getApiBaseUrl(baseUrl)}/review/${ticketId}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    REQUEST_TIMEOUT_MS,
    fetchImpl
  );
}

/**
 * Trigger the backend demo scenario seeder via POST /seed/scenario.
 */
export async function runDemoScenario({ baseUrl, fetchImpl = fetch } = {}) {
  return fetchWithTimeout(
    `${getApiBaseUrl(baseUrl)}/seed/scenario`,
    { method: "POST" },
    60000,
    fetchImpl
  );
}

/**
 * Extract report & ticket counts from POST /seed/scenario across P1's response shape
 * ({ reports_processed, tickets_count, tickets }) or fallback field aliases.
 */
export function extractSeedStats(seedResult) {
  if (!seedResult || typeof seedResult !== "object") return null;
  const rawReports = seedResult.reports_processed ?? seedResult.reports_created;
  const rawTickets = seedResult.tickets_count ?? seedResult.tickets_created;
  if (Number.isFinite(Number(rawReports)) && Number.isFinite(Number(rawTickets))) {
    return {
      totalReports: Number(rawReports),
      totalTickets: Number(rawTickets),
    };
  }
  if (Array.isArray(seedResult.tickets)) {
    return computeDedupStats(seedResult.tickets);
  }
  return null;
}

/**
 * Aggregate total citizen reports vs merged tickets for the compression counter.
 */
export function computeDedupStats(tickets) {
  if (!Array.isArray(tickets) || tickets.length === 0) {
    return { totalReports: 0, totalTickets: 0 };
  }
  const totalReports = tickets.reduce((sum, ticket) => {
    const count = Number(ticket?.report_count ?? 1);
    return sum + (Number.isFinite(count) && count > 0 ? count : 1);
  }, 0);
  return {
    totalReports,
    totalTickets: tickets.length,
  };
}

/**
 * Compute live KPI, category, severity, duplicate reduction, and SLA compliance metrics
 * strictly from real GET /tickets rows.
 */
export function computeAnalytics(tickets, nowMs = Date.now()) {
  const list = Array.isArray(tickets) ? tickets : [];
  const { totalReports, totalTickets } = computeDedupStats(list);
  const duplicatesMerged = Math.max(0, totalReports - totalTickets);
  const duplicateReductionPct =
    totalReports > 0 ? Math.round((duplicatesMerged / totalReports) * 100) : 0;

  let activeUnique = 0;
  let criticalCount = 0;
  let resolvedCount = 0;
  let slaCompliantCount = 0;
  const categoryCounts = {};
  const severityCounts = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };

  for (const ticket of list) {
    const status = String(ticket?.status || "open");
    if (status === "resolved") resolvedCount += 1;
    else if (status !== "rejected") activeUnique += 1;

    if (Boolean(ticket?.danger) && status !== "resolved" && status !== "rejected") {
      criticalCount += 1;
    }

    const sla = formatSlaRemaining(ticket?.sla_deadline, status, nowMs, "en");
    if (!sla.overdue) slaCompliantCount += 1;

    const cat = String(ticket?.category || "other");
    categoryCounts[cat] = (categoryCounts[cat] || 0) + 1;

    const sev = Math.max(1, Math.min(5, Number(ticket?.severity || 1)));
    severityCounts[sev] = (severityCounts[sev] || 0) + 1;
  }

  const slaCompliancePct =
    totalTickets > 0 ? Math.round((slaCompliantCount / totalTickets) * 100) : 100;

  return {
    totalReports,
    totalTickets,
    activeUnique,
    criticalCount,
    duplicatesMerged,
    resolvedCount,
    duplicateReductionPct,
    slaCompliancePct,
    categoryCounts,
    severityCounts,
  };
}

/**
 * Map Ticket.status and Ticket.needs_review into a 0..4 vertical timeline step index:
 * 0: Submitted, 1: Under Review, 2: Assigned, 3: In Progress, 4: Resolved
 */
export function getTimelineStage(ticket) {
  if (!ticket || typeof ticket !== "object") return 0;
  if (ticket.status === "resolved") return 4;
  if (ticket.status === "in_progress") return 3;
  if (ticket.status === "assigned") return 2;
  if (ticket.needs_review || ticket.status === "needs_review") return 1;
  return 0;
}

/**
 * Bucket active tickets into SLA urgency bands matching the Officer Command Dashboard:
 * withinSla (> 6h), twoToSixH (2h..6h), underTwoH (0..2h), overdue (<= 0).
 */
export function computeSlaBuckets(tickets, nowMs = Date.now()) {
  const active = (Array.isArray(tickets) ? tickets : []).filter(
    (t) => t?.status !== "resolved" && t?.status !== "rejected"
  );
  const counts = { withinSla: 0, twoToSixH: 0, underTwoH: 0, overdue: 0, totalActive: active.length };

  for (const ticket of active) {
    const deadlineMs = Date.parse(ticket?.sla_deadline || "");
    if (!Number.isFinite(deadlineMs)) {
      counts.withinSla += 1;
      continue;
    }
    const hoursLeft = (deadlineMs - nowMs) / 3600000;
    if (hoursLeft <= 0) counts.overdue += 1;
    else if (hoursLeft <= 2) counts.underTwoH += 1;
    else if (hoursLeft <= 6) counts.twoToSixH += 1;
    else counts.withinSla += 1;
  }

  return counts;
}

export function computeWardBreakdown(tickets) {
  const map = {};
  for (const t of Array.isArray(tickets) ? tickets : []) {
    const ward = String(t?.ward || "Unassigned").trim() || "Unassigned";
    map[ward] = (map[ward] || 0) + 1;
  }
  return Object.entries(map)
    .map(([ward, count]) => ({ ward, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 6);
}

export function formatShortTimestamp(iso) {
  const ms = Date.parse(iso || "");
  if (!Number.isFinite(ms)) return "—";
  try {
    return new Date(ms).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return String(iso);
  }
}
