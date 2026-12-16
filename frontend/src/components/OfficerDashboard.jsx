import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  fetchTickets,
  formatSlaRemaining,
  resolveAssetUrl,
  sortTicketsForDashboard,
  updateTicketStatus,
} from "../api";
import { formatTemplate, getText } from "../i18n";
import BeforeAfterSlider from "./BeforeAfterSlider";

const STATUS_KEYS = ["open", "assigned", "in_progress", "resolved"];

/**
 * Screen 3: Ward Officer Dashboard.
 */
export default function OfficerDashboard({ lang = "en", onTicketsLoaded, onRunDemo }) {
  const t = getText(lang);
  const to = t.officer;

  const [tickets, setTickets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [busyId, setBusyId] = useState(null);
  const [cardError, setCardError] = useState({});

  const [resolvingId, setResolvingId] = useState(null);
  const [afterFile, setAfterFile] = useState(null);
  const [resolutionNote, setResolutionNote] = useState("");

  const loadTickets = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await fetchTickets();
      setTickets(data);
      if (onTicketsLoaded) onTicketsLoaded(data);
    } catch (err) {
      setError(err.message || "Could not load officer ticket queue.");
    } finally {
      setLoading(false);
    }
  }, [onTicketsLoaded]);

  useEffect(() => {
    loadTickets();
  }, [loadTickets]);

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 10000);
    return () => clearInterval(id);
  }, []);

  const sortedTickets = useMemo(() => sortTicketsForDashboard(tickets), [tickets]);

  const handleStatusChange = async (ticket, nextStatus) => {
    if (nextStatus === "resolved") {
      setResolvingId(ticket.id);
      setAfterFile(null);
      setResolutionNote(ticket.resolution_note || "");
      setCardError((prev) => ({ ...prev, [ticket.id]: "" }));
      return;
    }

    setBusyId(ticket.id);
    setCardError((prev) => ({ ...prev, [ticket.id]: "" }));
    try {
      const updated = await updateTicketStatus(ticket.id, { status: nextStatus });
      setTickets((prev) => prev.map((tk) => (tk.id === ticket.id ? { ...tk, ...updated } : tk)));
    } catch (err) {
      setCardError((prev) => ({
        ...prev,
        [ticket.id]: err.message || `Failed to move ticket to ${nextStatus}.`,
      }));
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmResolve = async (event, ticketId) => {
    event.preventDefault();
    setBusyId(ticketId);
    setCardError((prev) => ({ ...prev, [ticketId]: "" }));
    try {
      const updated = await updateTicketStatus(ticketId, {
        status: "resolved",
        resolutionNote,
        afterPhotoFile: afterFile,
      });
      setTickets((prev) => prev.map((tk) => (tk.id === ticketId ? { ...tk, ...updated } : tk)));
      setResolvingId(null);
      setAfterFile(null);
      setResolutionNote("");
    } catch (err) {
      setCardError((prev) => ({
        ...prev,
        [ticketId]: err.message || "Failed to resolve ticket.",
      }));
    } finally {
      setBusyId(null);
    }
  };

  const dangerOpenCount = sortedTickets.filter(
    (tk) => Boolean(tk.danger) && tk.status !== "resolved" && tk.status !== "rejected"
  ).length;
  const breachedCount = sortedTickets.filter(
    (tk) => formatSlaRemaining(tk.sla_deadline, tk.status, nowMs, lang).overdue
  ).length;

  return (
    <section className="dashboard-screen">
      <div className="card dashboard-header-card">
        <div className="row-between wrap-row">
          <div>
            <h2 className="dashboard-heading">{to.heading}</h2>
            <p className={`muted ${breachedCount > 0 ? "has-breached" : ""}`}>
              {formatTemplate(to.summary, {
                total: sortedTickets.length,
                danger: dangerOpenCount,
                breached: breachedCount,
              })}
            </p>
          </div>
          <button
            type="button"
            className="btn btn-outline btn-compact"
            onClick={loadTickets}
            disabled={loading}
          >
            {loading ? t.refreshing : t.refresh}
          </button>
        </div>
      </div>

      {error && (
        <div className="card error-state" role="alert">
          <p className="alert alert-error">{error}</p>
          <button type="button" className="btn btn-outline btn-compact" onClick={loadTickets}>
            {t.retry}
          </button>
        </div>
      )}

      {!loading && sortedTickets.length === 0 && !error && (
        <div className="card empty-state">
          <p className="empty-title">{to.emptyTitle}</p>
          <p className="muted">{to.emptyHint}</p>
          {onRunDemo && (
            <button type="button" className="btn btn-demo btn-compact" onClick={onRunDemo}>
              {t.runDemo}
            </button>
          )}
        </div>
      )}

      <div className="ticket-list">
        {sortedTickets.map((ticket) => {
          const sla = formatSlaRemaining(ticket.sla_deadline, ticket.status, nowMs, lang);
          const isDangerPinned =
            Boolean(ticket.danger) && ticket.status !== "resolved" && ticket.status !== "rejected";
          const priorityValue = Number(ticket.priority_score ?? ticket.priority ?? 0).toFixed(1);
          const beforeUrl = resolveAssetUrl(ticket.primary_photo_url);
          const afterUrl = resolveAssetUrl(ticket.after_photo_url);
          const isBusy = busyId === ticket.id;

          return (
            <article
              key={ticket.id}
              className={`card ticket-card ${isDangerPinned ? "ticket-card-danger" : ""}`}
            >
              <div className="row-between wrap-row">
                <div>
                  <span className="muted mono">#{ticket.id}</span>{" "}
                  <strong className="ticket-category">
                    {t.categories[ticket.category] || ticket.category}
                  </strong>
                </div>
                <span
                  className={`sla-pill ${
                    sla.overdue
                      ? "sla-breached"
                      : ticket.status === "resolved"
                        ? "sla-resolved"
                        : "sla-active"
                  }`}
                >
                  {sla.label}
                </span>
              </div>

              {ticket.title && <p className="ticket-title">{ticket.title}</p>}

              <div className="badge-row">
                {isDangerPinned && <span className="badge badge-danger">{to.dangerPinned}</span>}
                <span className={`badge badge-status-${ticket.status}`}>
                  {t.statuses[ticket.status] || ticket.status}
                </span>
                <span className="badge badge-neutral">
                  {to.priority} {priorityValue}
                </span>
                <span className="badge badge-neutral">
                  {t.report.severityPrefix} {ticket.severity}/5
                </span>
                <span className="badge badge-neutral">
                  {to.reports}: {ticket.report_count ?? 1}
                </span>
              </div>

              <div
                className="status-action-row"
                role="group"
                aria-label={`Status for ticket #${ticket.id}`}
              >
                {STATUS_KEYS.map((statusKey) => {
                  const isCurrent = ticket.status === statusKey;
                  return (
                    <button
                      key={statusKey}
                      type="button"
                      className={`pill-btn ${isCurrent ? "is-active" : ""}`}
                      onClick={() => handleStatusChange(ticket, statusKey)}
                      disabled={isBusy}
                    >
                      {t.statuses[statusKey] || statusKey}
                    </button>
                  );
                })}
              </div>

              {resolvingId === ticket.id && (
                <form className="resolve-box" onSubmit={(e) => handleConfirmResolve(e, ticket.id)}>
                  <p className="section-label">{to.uploadResolve}</p>
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(e) => setAfterFile(e.target.files?.[0] || null)}
                    disabled={isBusy}
                    aria-label={to.uploadResolve}
                  />
                  <input
                    type="text"
                    placeholder={to.resolutionPlaceholder}
                    value={resolutionNote}
                    onChange={(e) => setResolutionNote(e.target.value)}
                    disabled={isBusy}
                    aria-label={to.resolutionPlaceholder}
                  />
                  <div className="button-grid">
                    <button type="submit" className="btn btn-primary btn-compact" disabled={isBusy}>
                      {isBusy ? to.saving : to.confirmResolve}
                    </button>
                    <button
                      type="button"
                      className="btn btn-outline btn-compact"
                      onClick={() => setResolvingId(null)}
                      disabled={isBusy}
                    >
                      {t.cancel}
                    </button>
                  </div>
                </form>
              )}

              {cardError[ticket.id] && (
                <p className="alert alert-error" role="alert">
                  {cardError[ticket.id]}
                </p>
              )}

              {(beforeUrl || afterUrl) && (
                <div className="slider-wrap">
                  <BeforeAfterSlider lang={lang} beforeUrl={beforeUrl} afterUrl={afterUrl} />
                </div>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
