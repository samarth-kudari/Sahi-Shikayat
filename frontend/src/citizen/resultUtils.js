/**
 * Pure helper mapping POST /reports payload to citizen display fields.
 * Never invents or recomputes classification, severity, SLA, or decision reasons.
 */
export function extractCitizenResultFields(data) {
  const payload = data && typeof data === "object" ? data : {};
  const ticket = payload.ticket && typeof payload.ticket === "object" ? payload.ticket : {};
  const report = payload.report && typeof payload.report === "object" ? payload.report : {};
  const classification =
    payload.classification && typeof payload.classification === "object"
      ? payload.classification
      : {};
  const dedupe = payload.dedupe && typeof payload.dedupe === "object" ? payload.dedupe : {};
  const photoCheck =
    payload.photo_check && typeof payload.photo_check === "object" ? payload.photo_check : {};

  const decision = String(dedupe.decision ?? report.dedupe_decision ?? "").toLowerCase();
  const category = ticket.category ?? classification.category ?? null;
  const severity = ticket.severity ?? classification.severity ?? null;
  const danger = Boolean(ticket.danger ?? classification.danger ?? false);
  const ticketId = ticket.id ?? report.ticket_id ?? null;
  const reportCount = ticket.report_count ?? null;
  const slaHours = ticket.sla_hours ?? null;

  const decisionReasons = Array.isArray(payload.decision_reasons)
    ? payload.decision_reasons.filter((item) => typeof item === "string" && item.trim())
    : [];

  const rawFlags = Array.isArray(report.fake_flags)
    ? report.fake_flags
    : Array.isArray(photoCheck.flags)
      ? photoCheck.flags
      : [];

  return {
    decision,
    category,
    severity,
    danger,
    ticketId,
    reportCount,
    slaHours,
    decisionReasons,
    fakeFlags: rawFlags,
  };
}
