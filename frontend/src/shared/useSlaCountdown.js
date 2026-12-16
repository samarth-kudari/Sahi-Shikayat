import { useEffect, useState } from "react";
import { formatTemplate, getText } from "./i18n/index.js";

function formatDuration(totalSeconds) {
  const secs = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(secs / 86400);
  const hours = Math.floor((secs % 86400) / 3600);
  const mins = Math.floor((secs % 3600) / 60);
  const remSecs = secs % 60;
  if (days >= 1) return `${days}d ${hours}h`;
  if (hours >= 1) return `${hours}h ${mins}m`;
  if (mins >= 1) return `${mins}m ${remSecs}s`;
  return `${remSecs}s`;
}

/**
 * Pure helper computing live SLA display purely from the backend's sla_due / sla_deadline timestamp.
 * Never invents or recalculates SLA hours on the client.
 */
export function computeSlaDisplay(slaDueIso, status, nowMs = Date.now(), lang = "en") {
  const t = getText(lang);
  if (status === "resolved") {
    return { label: t.common.slaResolved, breached: false, missing: false };
  }
  const deadlineMs = Date.parse(slaDueIso || "");
  if (!Number.isFinite(deadlineMs)) {
    return { label: t.common.notAvailable, breached: false, missing: true };
  }
  const diffSec = Math.round((deadlineMs - nowMs) / 1000);
  if (diffSec <= 0) {
    const time = formatDuration(Math.abs(diffSec));
    return {
      label: formatTemplate(t.common.slaOverdue, { time }),
      breached: true,
      missing: false,
    };
  }
  const time = formatDuration(diffSec);
  return {
    label: formatTemplate(t.common.slaRemaining, { time }),
    breached: false,
    missing: false,
  };
}

export function useSlaCountdown(slaDueIso, status, lang = "en") {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (status === "resolved" || !slaDueIso) return undefined;
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [slaDueIso, status]);

  return computeSlaDisplay(slaDueIso, status, nowMs, lang);
}
