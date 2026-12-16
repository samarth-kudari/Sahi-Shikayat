import React, { useEffect, useState } from "react";
import {
  extractTicketReasons,
  fetchTicketDetail,
  fetchTickets,
  formatSlaRemaining,
  getTimelineStage,
  resolveAssetUrl,
} from "../api";
import { getText } from "../i18n";
import BeforeAfterSlider from "./BeforeAfterSlider";

/**
 * Complaint Tracking screen: lookup by Ticket ID or quick-pick from active tickets,
 * showing the 5-stage progress timeline, SLA time left, reasons, and Before/After slider.
 */
export default function TrackIssue({ lang = "en", refreshSignal = 0 }) {
  const t = getText(lang);
  const tt = t.track;

  const [queryId, setQueryId] = useState("");
  const [recentTickets, setRecentTickets] = useState([]);
  const [ticket, setTicket] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    fetchTickets()
      .then((list) => setRecentTickets(list.slice(0, 8)))
      .catch(() => {});
  }, [refreshSignal]);

  const loadTicket = async (idValue) => {
    const cleanId = String(idValue || "").trim().replace(/^#/, "");
    if (!cleanId) return;
    setLoading(true);
    setError("");
    try {
      const data = await fetchTicketDetail(cleanId);
      setTicket(data);
    } catch (err) {
      setTicket(null);
      setError(err.status === 404 ? tt.notFound : err.message || tt.notFound);
    } finally {
      setLoading(false);
    }
  };

  const handleSearch = (event) => {
    event.preventDefault();
    loadTicket(queryId);
  };

  const stage = getTimelineStage(ticket);
  const stages = [
    tt.stageSubmitted,
    tt.stageReview,
    tt.stageAssigned,
    tt.stageInProgress,
    tt.stageResolved,
  ];
  const sla = ticket ? formatSlaRemaining(ticket.sla_deadline, ticket.status, Date.now(), lang) : null;
  const reasons = ticket ? extractTicketReasons(ticket) : [];

  return (
    <section className="track-screen">
      <div className="card">
        <h2 className="dashboard-heading">{tt.heading}</h2>
        <form className="track-search-row" onSubmit={handleSearch}>
          <input
            type="number"
            min="1"
            placeholder={tt.searchPlaceholder}
            value={queryId}
            onChange={(e) => setQueryId(e.target.value)}
            aria-label={tt.searchPlaceholder}
          />
          <button type="submit" className="btn btn-primary btn-compact" disabled={loading}>
            {loading ? t.loadingScreen : tt.searchBtn}
          </button>
        </form>

        {recentTickets.length > 0 && (
          <div className="track-quick-picks">
            <span className="muted">{tt.recentListLabel}</span>
            <div className="filter-pills">
              {recentTickets.map((tk) => (
                <button
                  key={tk.id}
                  type="button"
                  className={`pill-btn ${ticket?.id === tk.id ? "is-active" : ""}`}
                  onClick={() => {
                    setQueryId(String(tk.id));
                    loadTicket(tk.id);
                  }}
                >
                  #{tk.id} · {t.categories[tk.category] || tk.category}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {error && (
        <p className="alert alert-error" role="alert">
          {error}
        </p>
      )}

      {!ticket && !error && !loading && (
        <div className="card empty-state">
          <p className="muted">{tt.emptyState}</p>
        </div>
      )}

      {ticket && (
        <article className="card ticket-card">
          <div className="row-between wrap-row">
            <div>
              <span className="muted mono">#{ticket.id}</span>{" "}
              <strong className="ticket-category">
                {t.categories[ticket.category] || ticket.category}
              </strong>
            </div>
            <span className={`sla-pill ${sla?.overdue ? "sla-breached" : "sla-active"}`}>
              {sla?.label}
            </span>
          </div>

          {ticket.title && <p className="ticket-title">{ticket.title}</p>}

          <div className="badge-row">
            {ticket.danger && <span className="badge badge-danger">{t.report.dangerBadge}</span>}
            <span className={`badge badge-status-${ticket.status}`}>
              {t.statuses[ticket.status] || ticket.status}
            </span>
            <span className="badge badge-neutral">
              {t.report.reportCount}: {ticket.report_count ?? 1}
            </span>
          </div>

          <div>
            <p className="section-label">{tt.timelineTitle}</p>
            <ol className="timeline-list">
              {stages.map((label, idx) => {
                const done = idx <= stage;
                const current = idx === stage;
                return (
                  <li
                    key={label}
                    className={`timeline-step ${done ? "is-done" : ""} ${current ? "is-current" : ""}`}
                  >
                    <span className="timeline-dot" aria-hidden="true" />
                    <span>{label}</span>
                  </li>
                );
              })}
            </ol>
          </div>

          {reasons.length > 0 && (
            <div>
              <p className="section-label">{t.report.decisionReasons}</p>
              <ul className="reasons-list">
                {reasons.map((r, idx) => (
                  <li key={`${idx}-${r}`}>{r}</li>
                ))}
              </ul>
            </div>
          )}

          {(ticket.primary_photo_url || ticket.after_photo_url) && (
            <BeforeAfterSlider
              lang={lang}
              beforeUrl={resolveAssetUrl(ticket.primary_photo_url)}
              afterUrl={resolveAssetUrl(ticket.after_photo_url)}
            />
          )}
        </article>
      )}
    </section>
  );
}
