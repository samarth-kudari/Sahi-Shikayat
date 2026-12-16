/**
 * Pure map & drawer helpers (separates colour logic and reason extraction from DOM/Leaflet).
 * Red (#B3261E) is strictly reserved for danger tickets.
 */
export function getMarkerVisual(ticket) {
  const isDanger = Boolean(ticket?.danger) && ticket?.status !== "resolved";
  const sev = Number(ticket?.severity);
  const reportCount = Math.max(1, Number(ticket?.report_count || 1));

  let color = "#0B6B5A"; // Teal for low severity / resolved
  if (isDanger) {
    color = "#B3261E"; // Danger red ONLY for active danger
  } else if (ticket?.status !== "resolved" && Number.isFinite(sev) && sev >= 3) {
    color = "#B45309"; // Severity amber
  }

  return { color, isDanger, reportCount };
}

export function extractDrawerReasons(ticket) {
  if (!ticket || typeof ticket !== "object") return [];
  const list = [];
  for (const field of [ticket.ai_reason, ticket.review_reason]) {
    if (typeof field === "string" && field.trim()) {
      list.push(field.trim());
    }
  }
  if (Array.isArray(ticket.reports)) {
    for (const rep of ticket.reports) {
      if (!rep || typeof rep !== "object") continue;
      if (Array.isArray(rep.dedupe_reasons)) {
        for (const r of rep.dedupe_reasons) {
          if (typeof r === "string" && r.trim()) list.push(r.trim());
        }
      }
      if (typeof rep.ai_reason === "string" && rep.ai_reason.trim()) {
        list.push(rep.ai_reason.trim());
      }
    }
  }
  return [...new Set(list)];
}
