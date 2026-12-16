import React, { useEffect, useState } from "react";
import {
  extractTicketReasons,
  fetchTicketDetail,
  formatSlaRemaining,
  resolveAssetUrl,
} from "../api";
import { getText } from "../i18n";

/**
 * Bottom sheet / side drawer shown when tapping a Leaflet marker.
 */
export default function TicketDrawer({ lang = "en", ticket, onClose }) {
  const t = getText(lang);
  const tm = t.map;

  const [detail, setDetail] = useState(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!ticket) {
      setDetail(null);
      setDetailError("");
      return undefined;
    }

    let cancelled = false;
    setDetail(null);
    setDetailError("");
    setLoadingDetail(true);

    fetchTicketDetail(ticket.id)
      .then((data) => {
        if (!cancelled) setDetail(data);
      })
      .catch((err) => {
        if (!cancelled) {
          setDetailError(err.message || "Could not load full report history.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingDetail(false);
      });

    return () => {
      cancelled = true;
    };
  }, [ticket]);

  useEffect(() => {
    if (!ticket) return undefined;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(id);
  }, [ticket]);

  useEffect(() => {
    if (!ticket) return undefined;
    const onKeyDown = (event) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [ticket, onClose]);

  if (!ticket) return null;

  const active = detail || ticket;
  const categoryLabel = t.categories[active.category] || active.category;
  const statusLabel = t.statuses[active.status] || active.status;
  const sla = formatSlaRemaining(active.sla_deadline, active.status, nowMs, lang);
  const reasons = extractTicketReasons(active);
  const beforeUrl = resolveAssetUrl(active.primary_photo_url);
  const afterUrl = resolveAssetUrl(active.after_photo_url);

  return (
    <div className="drawer-backdrop" onClick={onClose} role="presentation">
      <aside
        className="ticket-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={`${tm.ticketLabel} #${active.id}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="drawer-handle" aria-hidden="true" />
        <div className="drawer-header">
          <div>
            <p className="muted mono">
              {tm.ticketLabel} #{active.id}
            </p>
            <h2 className="drawer-title">{categoryLabel}</h2>
          </div>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={onClose}
            aria-label={t.close}
          >
            {t.close}
          </button>
        </div>

        <div className="badge-row">
          {active.danger && <span className="badge badge-danger">{t.report.dangerBadge}</span>}
          <span className={`badge badge-status-${active.status}`}>{statusLabel}</span>
          <span className="badge badge-neutral">
            {t.report.severityPrefix} {active.severity}/5
          </span>
        </div>

        <dl className="result-metrics">
          <div className="metric">
            <dt>{t.report.reportCount}</dt>
            <dd>{active.report_count ?? 1}</dd>
          </div>
          <div className="metric">
            <dt>{tm.slaTimeLeft}</dt>
            <dd className={sla.overdue ? "text-danger" : ""}>{sla.label}</dd>
          </div>
        </dl>

        {active.ward && (
          <p className="muted drawer-meta">
            <strong>{tm.ward}:</strong> {active.ward}
          </p>
        )}

        <div className="drawer-section">
          <div className="row-between">
            <p className="section-label">{t.report.decisionReasons}</p>
            {loadingDetail && <span className="muted">{tm.loadingHistory}</span>}
          </div>
          {detailError && <p className="alert alert-warn">{detailError}</p>}
          {reasons.length > 0 ? (
            <ul className="reasons-list">
              {reasons.map((reason, idx) => (
                <li key={`${idx}-${reason}`}>{reason}</li>
              ))}
            </ul>
          ) : (
            <p className="muted">{tm.noDecisionReasons}</p>
          )}
        </div>

        <div className="drawer-section">
          <p className="section-label">{tm.beforeAfterTitle}</p>
          <div className="photo-compare-grid">
            <figure className="photo-card">
              <figcaption>{tm.before}</figcaption>
              {beforeUrl ? (
                <img src={beforeUrl} alt={tm.before} loading="lazy" decoding="async" />
              ) : (
                <div className="photo-empty">{tm.noBeforePhoto}</div>
              )}
            </figure>
            <figure className="photo-card">
              <figcaption>{tm.after}</figcaption>
              {afterUrl ? (
                <img src={afterUrl} alt={tm.after} loading="lazy" decoding="async" />
              ) : (
                <div className="photo-empty">{tm.pendingResolution}</div>
              )}
            </figure>
          </div>
        </div>
      </aside>
    </div>
  );
}
