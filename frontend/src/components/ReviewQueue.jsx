import React, { useCallback, useEffect, useState } from "react";
import {
  extractFakeFlags,
  extractTicketReasons,
  fetchReviewQueue,
  resolveAssetUrl,
  submitReviewDecision,
} from "../api";
import { formatTemplate, getText } from "../i18n";

/**
 * 3-Column Digital Evidence & Review Queue:
 * Col 1: Submitted Evidence (photo, ticket ID, timestamp)
 * Col 2: Verification Checks (authenticity score, EXIF camera/timestamp/GPS delta)
 * Col 3: Verdict & Actions (soft flag chips + plain-English reasons + Approve/Split/Reject)
 */
export default function ReviewQueue({ lang = "en" }) {
  const t = getText(lang);
  const tr = t.review;

  const [queue, setQueue] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState(null);
  const [notes, setNotes] = useState({});
  const [itemErrors, setItemErrors] = useState({});

  const loadQueue = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await fetchReviewQueue();
      setQueue(data);
    } catch (err) {
      setError(err.message || "Could not load review queue.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadQueue();
  }, [loadQueue]);

  const handleDecision = async (ticketId, action) => {
    setBusyId(ticketId);
    setItemErrors((prev) => ({ ...prev, [ticketId]: "" }));
    try {
      await submitReviewDecision(ticketId, {
        action,
        note: (notes[ticketId] || "").trim(),
      });
      setQueue((prev) => prev.filter((item) => item.id !== ticketId));
    } catch (err) {
      setItemErrors((prev) => ({
        ...prev,
        [ticketId]: err.message || `Review action '${action}' failed.`,
      }));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="review-screen">
      <div className="card dashboard-header-card">
        <div className="row-between wrap-row">
          <div>
            <h2 className="dashboard-heading">{tr.heading}</h2>
            <p className="muted">{formatTemplate(tr.summary, { count: queue.length })}</p>
          </div>
          <button
            type="button"
            className="btn btn-outline btn-compact"
            onClick={loadQueue}
            disabled={loading}
          >
            {loading ? t.refreshing : t.refresh}
          </button>
        </div>
      </div>

      {error && (
        <div className="card error-state" role="alert">
          <p className="alert alert-error">{error}</p>
          <button type="button" className="btn btn-outline btn-compact" onClick={loadQueue}>
            {t.retry}
          </button>
        </div>
      )}

      {!loading && queue.length === 0 && !error && (
        <div className="card empty-state">
          <p className="empty-title">{tr.emptyTitle}</p>
          <p className="muted">{tr.emptyHint}</p>
        </div>
      )}

      <div className="ticket-list">
        {queue.map((ticket) => {
          const flags = extractFakeFlags(ticket);
          const reasons = extractTicketReasons(ticket);
          const photoUrl = resolveAssetUrl(ticket.primary_photo_url);
          const latestReport =
            Array.isArray(ticket.reports) && ticket.reports.length > 0 ? ticket.reports[0] : {};
          const exif = latestReport.exif || {};
          const isReused = flags.some((f) => f.code === "PHOTO_REUSED");
          const verdictLabel = isReused
            ? tr.reusedLabel
            : flags.length > 0
              ? tr.flaggedLabel
              : tr.cleanLabel;
          const isBusy = busyId === ticket.id;

          return (
            <article key={ticket.id} className="card evidence-card">
              <div className="evidence-col">
                <p className="evidence-col-title">{tr.colEvidence}</p>
                <div className="row-between wrap-row">
                  <strong className="ticket-category">
                    #{ticket.id} · {t.categories[ticket.category] || ticket.category}
                  </strong>
                  {ticket.danger && <span className="badge badge-danger">{tr.danger}</span>}
                </div>
                {photoUrl && (
                  <img
                    src={photoUrl}
                    alt={`Ticket #${ticket.id}`}
                    className="review-photo"
                    loading="lazy"
                    decoding="async"
                  />
                )}
                <p className="muted mono">{ticket.created_at}</p>
              </div>

              <div className="evidence-col">
                <p className="evidence-col-title">{tr.colChecks}</p>
                <dl className="evidence-dl">
                  <div>
                    <dt>{tr.photoScore}</dt>
                    <dd>{latestReport.photo_score ?? "—"} / 100</dd>
                  </div>
                  <div>
                    <dt>{tr.exifCamera}</dt>
                    <dd>{exif.camera || "—"}</dd>
                  </div>
                  <div>
                    <dt>{tr.exifTimestamp}</dt>
                    <dd className="mono">{exif.timestamp || "—"}</dd>
                  </div>
                  <div>
                    <dt>{tr.exifGpsDist}</dt>
                    <dd>
                      {exif.gps_distance_m != null ? `${exif.gps_distance_m} m` : "—"}
                    </dd>
                  </div>
                </dl>
              </div>

              <div className="evidence-col">
                <p className="evidence-col-title">{tr.colResults}</p>
                <span className={`badge ${flags.length > 0 ? "badge-warn" : "badge-status-resolved"}`}>
                  {verdictLabel}
                </span>

                {flags.length > 0 && (
                  <ul className="flag-chip-list">
                    {flags.map((flag, idx) => (
                      <li key={`${flag.code}-${idx}`} className="flag-chip-row">
                        <span className="badge badge-warn">{flag.code}</span>
                        <span className="flag-reason">{flag.reason}</span>
                      </li>
                    ))}
                  </ul>
                )}

                {reasons.length > 0 && (
                  <ul className="reasons-list">
                    {reasons.map((r, idx) => (
                      <li key={`${idx}-${r}`}>{r}</li>
                    ))}
                  </ul>
                )}

                <input
                  type="text"
                  placeholder={tr.notePlaceholder}
                  value={notes[ticket.id] || ""}
                  onChange={(e) => setNotes((prev) => ({ ...prev, [ticket.id]: e.target.value }))}
                  disabled={isBusy}
                  aria-label={`${tr.notePlaceholder} #${ticket.id}`}
                />

                {itemErrors[ticket.id] && (
                  <p className="alert alert-error" role="alert">
                    {itemErrors[ticket.id]}
                  </p>
                )}

                <div className="review-actions">
                  <button
                    type="button"
                    className="btn btn-approve btn-compact"
                    onClick={() => handleDecision(ticket.id, "approve")}
                    disabled={isBusy}
                  >
                    {tr.approve}
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline btn-compact"
                    onClick={() => handleDecision(ticket.id, "split")}
                    disabled={isBusy}
                  >
                    {tr.split}
                  </button>
                  <button
                    type="button"
                    className="btn btn-reject btn-compact"
                    onClick={() => handleDecision(ticket.id, "reject")}
                    disabled={isBusy}
                  >
                    {tr.reject}
                  </button>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
