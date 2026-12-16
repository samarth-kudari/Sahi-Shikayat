import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  fetchTickets,
  formatSlaRemaining,
  resolveAssetUrl,
  sortTicketsForDashboard,
  updateTicketStatus,
} from "../api";
import BeforeAfterSlider from "./BeforeAfterSlider";

const STATUS_BUTTONS = [
  { value: "open", label: "Open" },
  { value: "assigned", label: "Assigned" },
  { value: "in_progress", label: "In Progress" },
  { value: "resolved", label: "Resolved" },
];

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

/**
 * Screen 3: Ward Officer Dashboard.
 * Sorts by priority_score (with active danger pinned on top), displays live SLA countdowns
 * that turn red when breached, updates status, uploads after-photos on resolve, and shows
 * an interactive Before/After comparison slider.
 */
export default function OfficerDashboard() {
  const [tickets, setTickets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [busyId, setBusyId] = useState(null);
  const [cardError, setCardError] = useState({});

  // Resolve panel state: { ticketId, file, note }
  const [resolvingId, setResolvingId] = useState(null);
  const [afterFile, setAfterFile] = useState(null);
  const [resolutionNote, setResolutionNote] = useState("");

  const loadTickets = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await fetchTickets();
      setTickets(data);
    } catch (err) {
      setError(err.message || "Could not load officer ticket queue.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadTickets();
  }, [loadTickets]);

  // Tick live SLA countdown every 10 seconds so breached SLAs turn red in real time.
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
      setTickets((prev) => prev.map((t) => (t.id === ticket.id ? { ...t, ...updated } : t)));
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
      setTickets((prev) => prev.map((t) => (t.id === ticketId ? { ...t, ...updated } : t)));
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
    (t) => Boolean(t.danger) && t.status !== "resolved" && t.status !== "rejected"
  ).length;
  const breachedCount = sortedTickets.filter(
    (t) => formatSlaRemaining(t.sla_deadline, t.status, nowMs).overdue
  ).length;

  return (
    <section className="dashboard-screen">
      <div className="card dashboard-header-card">
        <div className="row-between">
          <div>
            <h2 className="dashboard-heading">Ward Officer Queue</h2>
            <p className="muted">
              {sortedTickets.length} tickets · {dangerOpenCount} danger pinned ·{" "}
              <span className={breachedCount > 0 ? "text-danger" : ""}>
                {breachedCount} SLA breached
              </span>
            </p>
          </div>
          <button
            type="button"
            className="btn btn-outline btn-compact"
            onClick={loadTickets}
            disabled={loading}
          >
            {loading ? "Refreshing..." : "Refresh"}
          </button>
        </div>
      </div>

      {error && (
        <p className="alert alert-error" role="alert">
          {error}
        </p>
      )}

      {!loading && sortedTickets.length === 0 && !error && (
        <div className="card muted">No tickets in queue yet.</div>
      )}

      <div className="ticket-list">
        {sortedTickets.map((ticket) => {
          const sla = formatSlaRemaining(ticket.sla_deadline, ticket.status, nowMs);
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
              <div className="row-between">
                <div>
                  <span className="muted mono">#{ticket.id}</span>{" "}
                  <strong className="ticket-category">
                    {CATEGORY_LABELS[ticket.category] || ticket.category}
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
                {isDangerPinned && <span className="badge badge-danger">DANGER PINNED</span>}
                <span className={`badge badge-status-${ticket.status}`}>{ticket.status}</span>
                <span className="badge badge-neutral">Priority {priorityValue}</span>
                <span className="badge badge-neutral">Severity {ticket.severity}/5</span>
                <span className="badge badge-neutral">Reports: {ticket.report_count ?? 1}</span>
              </div>

              <div className="status-action-row" role="group" aria-label={`Status for ticket #${ticket.id}`}>
                {STATUS_BUTTONS.map((btn) => {
                  const isCurrent = ticket.status === btn.value;
                  return (
                    <button
                      key={btn.value}
                      type="button"
                      className={`pill-btn ${isCurrent ? "is-active" : ""}`}
                      onClick={() => handleStatusChange(ticket, btn.value)}
                      disabled={isBusy}
                    >
                      {btn.label}
                    </button>
                  );
                })}
              </div>

              {resolvingId === ticket.id && (
                <form
                  className="resolve-box"
                  onSubmit={(e) => handleConfirmResolve(e, ticket.id)}
                >
                  <p className="section-label">Upload After-Photo &amp; Resolve</p>
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(e) => setAfterFile(e.target.files?.[0] || null)}
                    disabled={isBusy}
                    aria-label="Upload after-resolution photo"
                  />
                  <input
                    type="text"
                    placeholder="Resolution note (e.g. Manhole cover replaced)"
                    value={resolutionNote}
                    onChange={(e) => setResolutionNote(e.target.value)}
                    disabled={isBusy}
                    aria-label="Resolution note"
                  />
                  <div className="button-grid">
                    <button type="submit" className="btn btn-primary btn-compact" disabled={isBusy}>
                      {isBusy ? "Saving..." : "Confirm Resolve"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-outline btn-compact"
                      onClick={() => setResolvingId(null)}
                      disabled={isBusy}
                    >
                      Cancel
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
                  <BeforeAfterSlider beforeUrl={beforeUrl} afterUrl={afterUrl} />
                </div>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
