/**
 * Pure officer helpers: PIN check and priority queue display sorting.
 * Never recomputes priority_score or SLA on the client.
 */
export function verifyOfficerPin(enteredPin, expectedPin) {
  const expected = String(expectedPin || "").trim();
  if (!expected) return false;
  return String(enteredPin || "").trim() === expected;
}

export function getDisplayPriorityScore(ticket) {
  const raw = ticket?.priority_score ?? ticket?.priority;
  if (raw === null || raw === undefined || raw === "") return null;
  const num = Number(raw);
  return Number.isFinite(num) ? Math.round(num) : null;
}

export function sortPriorityQueue(tickets) {
  const active = (Array.isArray(tickets) ? tickets : []).filter(
    (t) => t && t.status !== "resolved" && t.status !== "rejected"
  );
  return [...active].sort((a, b) => {
    const dangerDiff = Number(Boolean(b.danger)) - Number(Boolean(a.danger));
    if (dangerDiff !== 0) return dangerDiff;
    const scoreA = getDisplayPriorityScore(a) ?? -Infinity;
    const scoreB = getDisplayPriorityScore(b) ?? -Infinity;
    return scoreB - scoreA;
  });
}

export function isProofNeedsReview(ticketResponse) {
  return Boolean(ticketResponse?.needs_review) || ticketResponse?.status === "needs_review";
}

export function extractReviewReasons(ticket) {
  if (!ticket || typeof ticket !== "object") return [];
  const reasons = [];
  for (const text of [ticket.review_reason, ticket.ai_reason]) {
    if (typeof text === "string" && text.trim()) reasons.push(text.trim());
  }
  if (Array.isArray(ticket.reports)) {
    for (const rep of ticket.reports) {
      if (!rep || typeof rep !== "object") continue;
      if (Array.isArray(rep.dedupe_reasons)) {
        for (const r of rep.dedupe_reasons) {
          if (typeof r === "string" && r.trim()) reasons.push(r.trim());
        }
      }
    }
  }
  return [...new Set(reasons)];
}

export function extractReviewFlags(ticket) {
  const seen = new Map();
  if (!ticket || !Array.isArray(ticket.reports)) return [];
  for (const rep of ticket.reports) {
    if (!rep || !Array.isArray(rep.fake_flags)) continue;
    for (const flag of rep.fake_flags) {
      if (!flag) continue;
      const code = typeof flag === "string" ? flag : String(flag.code || "FLAG");
      const reason = typeof flag === "object" ? String(flag.reason || "") : "";
      const key = `${code}|${reason}`;
      if (!seen.has(key)) seen.set(key, { code, reason });
    }
  }
  return Array.from(seen.values());
}

export function guessMergeCandidateId(reviewTicket, allTickets) {
  const candidates = (Array.isArray(allTickets) ? allTickets : []).filter(
    (t) => t && t.id !== reviewTicket?.id && t.status !== "rejected" && t.status !== "resolved"
  );
  const text = String(reviewTicket?.review_reason || "");
  const match = text.match(/#(\d+)/);
  if (match) {
    const mentionedId = Number(match[1]);
    if (candidates.some((c) => c.id === mentionedId)) return mentionedId;
  }
  return candidates[0]?.id ?? null;
}

/**
 * O7: Compute real "X reports became Y tickets" counter from POST /seed/scenario
 * response or current GET /tickets rows. Never hardcodes numbers.
 */
export function computeDemoCounts(seedResponse, tickets) {
  if (seedResponse && typeof seedResponse === "object") {
    const processed = Number(seedResponse.reports_processed);
    const ticketList = Array.isArray(seedResponse.tickets) ? seedResponse.tickets : null;
    const ticketTotal = Number(
      seedResponse.tickets_count ?? (ticketList ? ticketList.length : NaN)
    );
    if (Number.isFinite(processed) && Number.isFinite(ticketTotal)) {
      return { reports: processed, tickets: ticketTotal };
    }
  }

  const list = Array.isArray(tickets) ? tickets : [];
  if (list.length === 0) return { reports: 0, tickets: 0 };
  const reports = list.reduce((sum, tk) => {
    const cnt = Number(tk?.report_count ?? 1);
    return sum + (Number.isFinite(cnt) && cnt > 0 ? cnt : 1);
  }, 0);
  return { reports, tickets: list.length };
}

export function isTicketBreached(ticket, nowMs = Date.now()) {
  if (!ticket || ticket.status === "resolved" || ticket.status === "rejected") {
    return false;
  }
  if (ticket.sla_breached === true) return true;
  const deadlineMs = Date.parse(ticket.sla_due || ticket.sla_deadline || "");
  return Number.isFinite(deadlineMs) && deadlineMs <= nowMs;
}

export function computeOfficerKpis(tickets, reviewQueue, nowMs = Date.now()) {
  const active = sortPriorityQueue(tickets);
  const dangerCount = active.filter((t) => Boolean(t.danger)).length;
  const breachedCount = active.filter((t) => isTicketBreached(t, nowMs)).length;
  const resolvedCount = (Array.isArray(tickets) ? tickets : []).filter(
    (t) => t && t.status === "resolved"
  ).length;
  const reviewCount = Array.isArray(reviewQueue) ? reviewQueue.length : 0;
  return {
    activeCount: active.length,
    dangerCount,
    breachedCount,
    reviewCount,
    resolvedCount,
  };
}

export function filterPriorityQueue(
  queue,
  { query = "", filterMode = "all", nowMs = Date.now() } = {}
) {
  const list = Array.isArray(queue) ? queue : [];
  const q = String(query || "").trim().toLowerCase();
  return list.filter((tk) => {
    if (!tk) return false;
    if (filterMode === "danger" && !tk.danger) return false;
    if (filterMode === "breached" && !isTicketBreached(tk, nowMs)) return false;
    if (!q) return true;
    const hay = [
      `#${tk.id}`,
      String(tk.id ?? ""),
      tk.category || "",
      tk.status || "",
      tk.title || "",
    ]
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  });
}
