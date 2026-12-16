import React from "react";

const CATEGORY_LABELS = {
  pothole: "Pothole",
  garbage: "Garbage",
  waterlogging: "Waterlogging",
  streetlight: "Streetlight",
  open_manhole: "Open Manhole",
  live_wire: "Live Wire",
  fallen_tree: "Fallen Tree",
  other: "Other",
  unclear: "Needs Review",
};

const DECISION_LABELS = {
  merge: "Merged with existing ticket",
  new: "New ticket created",
  review: "Flagged for officer review",
};

/**
 * Displays the triage outcome returned by POST /reports:
 * category, severity, danger badge, ticket ID, report count, and decision reasons.
 */
export default function ResultCard({ result, onReportAnother }) {
  if (!result) return null;

  const categoryLabel = CATEGORY_LABELS[result.category] || result.category;
  const severityValue = result.severity ?? "?";
  const severityTone =
    result.severity >= 4 ? "high" : result.severity >= 2 ? "mid" : "low";

  return (
    <section className="card result-card" aria-live="polite">
      <div className="result-header">
        <div>
          <p className="eyebrow">Report Submitted</p>
          <h2 className="result-title">{categoryLabel}</h2>
        </div>
        <div className="badge-row">
          {result.danger && (
            <span className="badge badge-danger">DANGER TO LIFE</span>
          )}
          <span className={`badge badge-severity-${severityTone}`}>
            Severity {severityValue}/5
          </span>
        </div>
      </div>

      <dl className="result-metrics">
        <div className="metric">
          <dt>Ticket ID</dt>
          <dd className="mono">#{String(result.ticketId)}</dd>
        </div>
        <div className="metric">
          <dt>Report Count</dt>
          <dd>{result.reportCount}</dd>
        </div>
        {result.decision && (
          <div className="metric">
            <dt>Triage Action</dt>
            <dd>{DECISION_LABELS[result.decision] || result.decision}</dd>
          </div>
        )}
        {result.slaHours != null && (
          <div className="metric">
            <dt>Target SLA</dt>
            <dd>{result.slaHours}h</dd>
          </div>
        )}
      </dl>

      {result.flags && result.flags.length > 0 && (
        <div className="flags-box">
          <p className="section-label">Photo Check Signals</p>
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
        <p className="section-label">Decision Reasons</p>
        {result.reasons.length > 0 ? (
          <ul className="reasons-list">
            {result.reasons.map((reason, idx) => (
              <li key={`${idx}-${reason}`}>{reason}</li>
            ))}
          </ul>
        ) : (
          <p className="muted">No additional decision reasons returned.</p>
        )}
      </div>

      <button
        type="button"
        className="btn btn-secondary btn-full"
        onClick={onReportAnother}
      >
        Report Another Issue
      </button>
    </section>
  );
}
