import React, { useEffect, useState } from "react";
import {
  extractTicketReasons,
  fetchTicketDetail,
  formatSlaRemaining,
  resolveAssetUrl,
} from "../api";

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

const STATUS_LABELS = {
  open: "Open",
  in_progress: "In Progress",
  resolved: "Resolved",
  needs_review: "Needs Review",
  rejected: "Rejected",
};

/**
 * Bottom sheet / side drawer shown when tapping a Leaflet marker.
 * Immediately renders list-level ticket data and enriches with GET /tickets/{id}
 * to display full per-report decision reasons and before/after photos.
 */
export default function TicketDrawer({ ticket, onClose }) {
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

  // Keep SLA countdown fresh while the drawer stays open.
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
  const categoryLabel = CATEGORY_LABELS[active.category] || active.category;
  const statusLabel = STATUS_LABELS[active.status] || active.status;
  const sla = formatSlaRemaining(active.sla_deadline, active.status, nowMs);
  const reasons = extractTicketReasons(active);
  const beforeUrl = resolveAssetUrl(active.primary_photo_url);
  const afterUrl = resolveAssetUrl(active.after_photo_url);

  return (
    <div className="drawer-backdrop" onClick={onClose} role="presentation">
      <aside
        className="ticket-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={`Ticket #${active.id} details`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="drawer-handle" aria-hidden="true" />
        <div className="drawer-header">
          <div>
            <p className="muted mono">Ticket #{active.id}</p>
            <h2 className="drawer-title">{categoryLabel}</h2>
          </div>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={onClose}
            aria-label="Close ticket details"
          >
            Close
          </button>
        </div>

        <div className="badge-row">
          {active.danger && <span className="badge badge-danger">DANGER TO LIFE</span>}
          <span className={`badge badge-status-${active.status}`}>{statusLabel}</span>
          <span className="badge badge-neutral">Severity {active.severity}/5</span>
        </div>

        <dl className="result-metrics">
          <div className="metric">
            <dt>Report Count</dt>
            <dd>{active.report_count ?? 1}</dd>
          </div>
          <div className="metric">
            <dt>SLA Time Left</dt>
            <dd className={sla.overdue ? "text-danger" : ""}>{sla.label}</dd>
          </div>
        </dl>

        {active.ward && (
          <p className="muted drawer-meta">
            <strong>Ward:</strong> {active.ward}
          </p>
        )}

        <div className="drawer-section">
          <div className="row-between">
            <p className="section-label">Decision Reasons</p>
            {loadingDetail && <span className="muted">Loading history...</span>}
          </div>
          {detailError && <p className="alert alert-warn">{detailError}</p>}
          {reasons.length > 0 ? (
            <ul className="reasons-list">
              {reasons.map((reason, idx) => (
                <li key={`${idx}-${reason}`}>{reason}</li>
              ))}
            </ul>
          ) : (
            <p className="muted">No decision reasons recorded yet.</p>
          )}
        </div>

        <div className="drawer-section">
          <p className="section-label">Before &amp; After Photos</p>
          <div className="photo-compare-grid">
            <figure className="photo-card">
              <figcaption>Before</figcaption>
              {beforeUrl ? (
                <img src={beforeUrl} alt="Reported issue before repair" />
              ) : (
                <div className="photo-empty">No before photo</div>
              )}
            </figure>
            <figure className="photo-card">
              <figcaption>After</figcaption>
              {afterUrl ? (
                <img src={afterUrl} alt="Issue after repair" />
              ) : (
                <div className="photo-empty">Pending resolution</div>
              )}
            </figure>
          </div>
        </div>
      </aside>
    </div>
  );
}
