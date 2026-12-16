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
