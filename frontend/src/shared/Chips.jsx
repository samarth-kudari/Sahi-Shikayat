import React from "react";
import { AlertIcon, CheckCircleIcon, ClockIcon, FlagIcon } from "./icons";
import { formatTemplate, getText } from "./i18n/index.js";

const RED_FLAG_CODES = new Set(["PHOTO_REUSED", "GPS_MISMATCH"]);

export function SeverityMeter({ severity, danger = false, lang = "en" }) {
  const t = getText(lang);
  const num = Number(severity);
  if (!Number.isFinite(num) || num < 1 || num > 5) {
    return <span className="muted">{t.common.notAvailable}</span>;
  }
  const level = Math.round(num);
  const fillClass = danger || level >= 5 ? "is-danger" : level >= 3 ? "is-amber" : "is-filled";
  return (
    <div className="severity-meter">
      <div className="severity-segments" aria-hidden="true">
        {[1, 2, 3, 4, 5].map((idx) => (
          <span key={idx} className={`severity-seg ${idx <= level ? fillClass : ""}`} />
        ))}
      </div>
      <span className="severity-text">{formatTemplate(t.common.severityLabel, { n: level })}</span>
    </div>
  );
}

export function DangerChip({ danger, lang = "en" }) {
  const t = getText(lang);
  if (!danger) return null;
  return (
    <span className="chip chip-danger">
      <AlertIcon size={13} />
      <span>{t.common.dangerBadge}</span>
    </span>
  );
}

export function StatusChip({ status, lang = "en" }) {
  const t = getText(lang);
  const key = String(status || "").trim();
  const label = t.statuses[key] || key || t.common.notAvailable;
  const cls =
    key === "resolved"
      ? "chip chip-teal"
      : key === "needs_review"
        ? "chip chip-amber"
        : key === "rejected"
          ? "chip chip-danger"
          : "chip";
  return (
    <span className={cls}>
      {key === "resolved" ? <CheckCircleIcon size={13} /> : <ClockIcon size={13} />}
      <span>{label}</span>
    </span>
  );
}

export function FakeFlagChip({ code, reason, softCitizenMode = false, lang = "en" }) {
  const t = getText(lang);
  const normCode = String(code || "").trim().toUpperCase();
  const label = t.flags[normCode] || normCode || t.common.notAvailable;
  const isHighRisk = RED_FLAG_CODES.has(normCode);
  const cls = softCitizenMode
    ? "chip chip-amber"
    : isHighRisk
      ? "chip chip-danger"
      : "chip chip-amber";
  return (
    <div className="row-wrap">
      <span className={cls}>
        <FlagIcon size={13} />
        <span>{label}</span>
      </span>
      {softCitizenMode && <span className="muted">({t.common.softSignal})</span>}
      {reason && <span className="muted">{reason}</span>}
    </div>
  );
}
