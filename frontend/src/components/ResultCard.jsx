import React from "react";
import { getText } from "../i18n";

/**
 * Displays the triage outcome returned by POST /reports:
 * category, severity, danger badge, ticket ID, report count, and decision reasons.
 */
export default function ResultCard({ lang = "en", result, onReportAnother }) {
  if (!result) return null;

  const t = getText(lang);
  const tr = t.report;
  const categoryLabel = t.categories[result.category] || result.category;
  const severityValue = result.severity ?? "?";
  const severityTone =
    result.severity >= 4 ? "high" : result.severity >= 2 ? "mid" : "low";

  return (
    <section className="card result-card" aria-live="polite">
      <div className="result-header">
        <div>
          <p className="eyebrow">{tr.submittedEyebrow}</p>
          <h2 className="result-title">{categoryLabel}</h2>
        </div>
        <div className="badge-row">
          {result.danger && <span className="badge badge-danger">{tr.dangerBadge}</span>}
          <span className={`badge badge-severity-${severityTone}`}>
            {tr.severityPrefix} {severityValue}/5
          </span>
        </div>
      </div>

      <dl className="result-metrics">
        <div className="metric">
          <dt>{tr.ticketId}</dt>
          <dd className="mono">#{String(result.ticketId)}</dd>
        </div>
        <div className="metric">
          <dt>{tr.reportCount}</dt>
          <dd>{result.reportCount}</dd>
        </div>
        {result.decision && (
          <div className="metric">
            <dt>{tr.triageAction}</dt>
            <dd>{t.decisions[result.decision] || result.decision}</dd>
          </div>
        )}
        {result.slaHours != null && (
          <div className="metric">
            <dt>{tr.targetSla}</dt>
            <dd>{result.slaHours}h</dd>
          </div>
        )}
      </dl>

      {result.flags && result.flags.length > 0 && (
        <div className="flags-box">
          <p className="section-label">{tr.photoSignals}</p>
          <div className="badge-row">
            {result.flags.map((flag, idx) => {
              const code = typeof flag === "string" ? flag : flag.code;
              const title = typeof flag === "object" ? flag.reason : "";
              return (
                <span key={`${code}-${idx}`} className="badge badge-warn" title={title}>
                  {code}
                </span>
              );
            })}
          </div>
        </div>
      )}

      <div className="reasons-box">
        <p className="section-label">{tr.decisionReasons}</p>
        {result.reasons.length > 0 ? (
          <ul className="reasons-list">
            {result.reasons.map((reason, idx) => (
              <li key={`${idx}-${reason}`}>{reason}</li>
            ))}
          </ul>
        ) : (
          <p className="muted">{tr.noReasons}</p>
        )}
      </div>

      <button
        type="button"
        className="btn btn-secondary btn-full"
        onClick={onReportAnother}
      >
        {tr.reportAnother}
      </button>
    </section>
  );
}
