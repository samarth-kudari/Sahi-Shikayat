import React, { useCallback, useEffect, useState } from "react";
import {
  extractFakeFlags,
  extractTicketReasons,
  fetchReviewQueue,
  formatShortTimestamp,
  resolveAssetUrl,
  submitReviewDecision,
} from "../api";
import { formatTemplate, getText } from "../i18n";

/**
 * 3-Column Digital Evidence Verification & Review Queue (Image 5):
 * Col 1: Submitted Evidence (photo, ID, timestamp)
 * Col 2: Verification Checks (pHash, EXIF metadata, timestamp & GPS consistency cards)
 * Col 3: Verdict, Authenticity Score bar, Reasons for Flagging, and Approve/Split/Reject
 */
export default function ReviewQueue({ lang = "en", refreshSignal = 0 }) {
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
  }, [loadQueue, refreshSignal]);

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
          const photoScore =
            typeof latestReport.photo_score === "number" ? latestReport.photo_score : 100;
          const flagCodes = new Set(flags.map((f) => f.code));
          const isReused = flagCodes.has("PHOTO_REUSED");
          const verdictLabel = isReused
            ? tr.reusedLabel
            : flags.length > 0
              ? tr.flaggedLabel
              : tr.cleanLabel;
          const isBusy = busyId === ticket.id;

          return (
            <article key={ticket.id} className="card evidence-card">
              {/* Column 1: Submitted Evidence */}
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
                <p className="muted mono">{formatShortTimestamp(ticket.created_at)}</p>
              </div>

              {/* Column 2: Verification Checks (Image 5 stacked cards) */}
              <div className="evidence-col">
                <p className="evidence-col-title">{tr.colChecks}</p>
                <div className="check-stack">
                  <div className={`check-row ${isReused ? "is-warn" : "is-ok"}`}>
                    <span>Perceptual Hash (pHash)</span>
                    <strong className="mono">
                      {isReused ? "Matched (<= 8)" : latestReport.photo_hash || "Unique"}
                    </strong>
                  </div>
                  <div className={`check-row ${flagCodes.has("NO_EXIF") ? "is-soft" : "is-ok"}`}>
                    <span>{tr.exifCamera}</span>
                    <strong>{flagCodes.has("NO_EXIF") ? "Missing EXIF" : exif.camera || "Present"}</strong>
                  </div>
                  <div className={`check-row ${flagCodes.has("OLD_PHOTO") ? "is-warn" : "is-ok"}`}>
                    <span>{tr.exifTimestamp}</span>
                    <strong className="mono">{exif.timestamp || "—"}</strong>
                  </div>
                  <div className={`check-row ${flagCodes.has("GPS_MISMATCH") ? "is-warn" : "is-ok"}`}>
                    <span>{tr.exifGpsDist}</span>
                    <strong>
                      {exif.gps_distance_m != null ? `${exif.gps_distance_m} m` : "—"}
                    </strong>
                  </div>
                </div>
              </div>

              {/* Column 3: Verdict, Score Bar, Reasons & Actions */}
              <div className="evidence-col">
                <p className="evidence-col-title">{tr.colResults}</p>
                <div className={`verdict-banner ${flags.length > 0 ? "is-warn" : "is-ok"}`}>
                  <strong>{verdictLabel}</strong>
                </div>

                <div className="score-meter-wrap">
                  <div className="row-between">
                    <span className="muted">{tr.photoScore}</span>
                    <strong>{photoScore}%</strong>
                  </div>
                  <div className="bar-track">
                    <div
                      className="bar-fill"
                      style={{
                        width: `${photoScore}%`,
                        background: photoScore >= 75 ? "#22C55E" : photoScore >= 45 ? "#EAB308" : "#EF4444",
                      }}
                    />
                  </div>
                </div>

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
