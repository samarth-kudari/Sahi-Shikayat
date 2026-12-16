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
 * Review Tab: Lists GET /review-queue tickets with fake-photo flag chips + plain-English
 * reasons, and Approve / Split / Reject buttons wired to POST /review/{ticket_id}.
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
          const isBusy = busyId === ticket.id;

          return (
            <article key={ticket.id} className="card ticket-card">
              <div className="row-between wrap-row">
                <div>
                  <span className="muted mono">#{ticket.id}</span>{" "}
                  <strong className="ticket-category">
                    {t.categories[ticket.category] || ticket.category}
                  </strong>
                </div>
                <div className="badge-row">
                  {ticket.danger && <span className="badge badge-danger">{tr.danger}</span>}
                  <span className={`badge badge-status-${ticket.status}`}>
                    {t.statuses[ticket.status] || ticket.status}
                  </span>
                </div>
              </div>

              {ticket.title && <p className="ticket-title">{ticket.title}</p>}

              {photoUrl && (
                <img
                  src={photoUrl}
                  alt={`Ticket #${ticket.id}`}
                  className="review-photo"
                  loading="lazy"
                  decoding="async"
                />
              )}

              {flags.length > 0 && (
                <div className="flags-panel">
                  <p className="section-label">{tr.fakeSignals}</p>
                  <ul className="flag-chip-list">
                    {flags.map((flag, idx) => (
                      <li key={`${flag.code}-${idx}`} className="flag-chip-row">
                        <span className="badge badge-warn">{flag.code}</span>
                        <span className="flag-reason">{flag.reason}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {reasons.length > 0 && (
                <div className="drawer-section">
                  <p className="section-label">{tr.triageReasons}</p>
                  <ul className="reasons-list">
                    {reasons.map((r, idx) => (
                      <li key={`${idx}-${r}`}>{r}</li>
                    ))}
                  </ul>
                </div>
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
            </article>
          );
        })}
      </div>
    </section>
  );
}
