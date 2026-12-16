import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  computeAnalytics,
  extractTicketReasons,
  fetchTicketDetail,
  fetchTickets,
  formatSlaRemaining,
  getSeverityColor,
  resolveAssetUrl,
  sortTicketsForDashboard,
  updateTicketStatus,
} from "../api";
import { formatTemplate, getText } from "../i18n";
import BeforeAfterSlider from "./BeforeAfterSlider";

const STATUS_KEYS = ["open", "assigned", "in_progress", "resolved"];

function CategoryDonut({ categoryCounts, total, labels }) {
  const entries = Object.entries(categoryCounts).sort((a, b) => b[1] - a[1]);
  const palette = ["#0B2239", "#00A99D", "#F97316", "#EF4444", "#EAB308", "#3B82F6", "#22C55E"];

  if (total === 0) {
    return <p className="muted">No ticket data yet.</p>;
  }

  let offset = 0;
  const radius = 38;
  const circumference = 2 * Math.PI * radius;

  return (
    <div className="donut-wrap">
      <svg width="110" height="110" viewBox="0 0 100 100" aria-label="Category distribution">
        <circle cx="50" cy="50" r={radius} fill="none" stroke="#E5E7EB" strokeWidth="14" />
        {entries.map(([cat, count], idx) => {
          const slice = (count / total) * circumference;
          const el = (
            <circle
              key={cat}
              cx="50"
              cy="50"
              r={radius}
              fill="none"
              stroke={palette[idx % palette.length]}
              strokeWidth="14"
              strokeDasharray={`${slice} ${circumference}`}
              strokeDashoffset={-offset}
              transform="rotate(-90 50 50)"
            />
          );
          offset += slice;
          return el;
        })}
        <text x="50" y="54" textAnchor="middle" fontSize="14" fontWeight="700" fill="#0B2239">
          {total}
        </text>
      </svg>
      <ul className="donut-legend">
        {entries.map(([cat, count], idx) => (
          <li key={cat}>
            <span className="dot" style={{ background: palette[idx % palette.length] }} />
            <span>{labels[cat] || cat}</span>
            <strong>{count}</strong>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Ward Officer Command Dashboard with Midnight Navy sidebar:
 * - Priority Queue (danger pinned, live SLA, status updates, resolve + after-photo slider)
 * - Duplicate Clusters split view (master ticket + 50m/20m linked reports from GET /tickets/{id})
 * - Live Analytics (SVG Donut + Severity bars + Duplicate Reduction % + SLA Compliance %)
 */
export default function OfficerDashboard({ lang = "en", onTicketsLoaded, onRunDemo }) {
  const t = getText(lang);
  const to = t.officer;

  const [section, setSection] = useState("queue"); // "queue" | "duplicates" | "analytics"
  const [tickets, setTickets] = useState([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [busyId, setBusyId] = useState(null);
  const [cardError, setCardError] = useState({});

  const [resolvingId, setResolvingId] = useState(null);
  const [afterFile, setAfterFile] = useState(null);
  const [resolutionNote, setResolutionNote] = useState("");

  // Duplicate cluster split-screen selection
  const [selectedMasterId, setSelectedMasterId] = useState(null);
  const [masterDetail, setMasterDetail] = useState(null);
  const [loadingMaster, setLoadingMaster] = useState(false);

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
  const analytics = useMemo(() => computeAnalytics(tickets, nowMs), [tickets, nowMs]);

  const filteredTickets = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return sortedTickets;
    return sortedTickets.filter((tk) =>
      [tk.id, tk.title, tk.category, tk.ward, tk.status]
        .map((v) => String(v || "").toLowerCase())
        .some((v) => v.includes(q))
    );
  }, [sortedTickets, search]);

  const clusterRanked = useMemo(
    () => [...tickets].sort((a, b) => Number(b.report_count ?? 1) - Number(a.report_count ?? 1)),
    [tickets]
  );

  useEffect(() => {
    if (section !== "duplicates" || clusterRanked.length === 0) return;
    const targetId = selectedMasterId || clusterRanked[0].id;
    setSelectedMasterId(targetId);
    setLoadingMaster(true);
    fetchTicketDetail(targetId)
      .then((data) => setMasterDetail(data))
      .catch(() => setMasterDetail(null))
      .finally(() => setLoadingMaster(false));
  }, [section, clusterRanked, selectedMasterId]);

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

  const breachedCount = sortedTickets.filter(
    (tk) => formatSlaRemaining(tk.sla_deadline, tk.status, nowMs, lang).overdue
  ).length;

  return (
    <section className="command-layout">
      <aside className="command-sidebar" aria-label="Officer command sections">
        <p className="sidebar-title">{to.heading}</p>
        <div className="sidebar-nav">
          <button
            type="button"
            className={`sidebar-btn ${section === "queue" ? "is-active" : ""}`}
            onClick={() => setSection("queue")}
          >
            {to.navQueue} ({tickets.length})
          </button>
          <button
            type="button"
            className={`sidebar-btn ${section === "duplicates" ? "is-active" : ""}`}
            onClick={() => setSection("duplicates")}
          >
            {to.navDuplicates}
          </button>
          <button
            type="button"
            className={`sidebar-btn ${section === "analytics" ? "is-active" : ""}`}
            onClick={() => setSection("analytics")}
          >
            {to.navAnalytics}
          </button>
        </div>
      </aside>

      <div className="command-main">
        <div className="card dashboard-header-card">
          <div className="row-between wrap-row">
            <div>
              <h2 className="dashboard-heading">{to.heading}</h2>
              <p className={`muted ${breachedCount > 0 ? "has-breached" : ""}`}>
                {formatTemplate(to.summary, {
                  total: sortedTickets.length,
                  danger: analytics.criticalCount,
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
          {section === "queue" && (
            <input
              type="search"
              className="dashboard-search"
              placeholder={to.searchPlaceholder}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label={to.searchPlaceholder}
            />
          )}
        </div>

        {error && (
          <div className="card error-state" role="alert">
            <p className="alert alert-error">{error}</p>
            <button type="button" className="btn btn-outline btn-compact" onClick={loadTickets}>
              {t.retry}
            </button>
          </div>
        )}

        {section === "queue" && (
          <>
            {!loading && filteredTickets.length === 0 && !error && (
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
              {filteredTickets.map((ticket) => {
                const sla = formatSlaRemaining(ticket.sla_deadline, ticket.status, nowMs, lang);
                const isDangerPinned =
                  Boolean(ticket.danger) &&
                  ticket.status !== "resolved" &&
                  ticket.status !== "rejected";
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
                      {STATUS_KEYS.map((statusKey) => (
                        <button
                          key={statusKey}
                          type="button"
                          className={`pill-btn ${ticket.status === statusKey ? "is-active" : ""}`}
                          onClick={() => handleStatusChange(ticket, statusKey)}
                          disabled={isBusy}
                        >
                          {t.statuses[statusKey] || statusKey}
                        </button>
                      ))}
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
          </>
        )}

        {section === "duplicates" && (
          <div className="card">
            <h3 className="section-heading">{to.dupTitle}</h3>
            <p className="muted">{to.dupSubtitle}</p>
            {clusterRanked.length === 0 ? (
              <p className="muted">{to.emptyTitle}</p>
            ) : (
              <div className="split-grid">
                <div className="cluster-list">
                  {clusterRanked.map((tk) => (
                    <button
                      key={tk.id}
                      type="button"
                      className={`cluster-item ${selectedMasterId === tk.id ? "is-active" : ""}`}
                      onClick={() => setSelectedMasterId(tk.id)}
                    >
                      <div className="row-between">
                        <strong>
                          #{tk.id} {t.categories[tk.category] || tk.category}
                        </strong>
                        <span className="badge badge-neutral">
                          {tk.report_count ?? 1} {to.reports}
                        </span>
                      </div>
                      <span className="muted">{tk.title}</span>
                    </button>
                  ))}
                </div>
                <div className="cluster-detail">
                  {loadingMaster ? (
                    <p className="muted">{t.loadingScreen}</p>
                  ) : masterDetail ? (
                    <>
                      <h4 className="section-heading">
                        Master Ticket #{masterDetail.id} ({masterDetail.report_count ?? 1} reports)
                      </h4>
                      <p className="muted">{masterDetail.ai_reason}</p>
                      <ul className="reasons-list">
                        {extractTicketReasons(masterDetail).map((r, i) => (
                          <li key={`${i}-${r}`}>{r}</li>
                        ))}
                      </ul>
                    </>
                  ) : null}
                </div>
              </div>
            )}
          </div>
        )}

        {section === "analytics" && (
          <div className="analytics-grid">
            <div className="card">
              <h3 className="section-heading">{to.analyticsTitle}</h3>
              <p className="muted">{to.analyticsSubtitle}</p>
              <dl className="result-metrics">
                <div className="metric">
                  <dt>{to.dupReduction}</dt>
                  <dd>{analytics.duplicateReductionPct}%</dd>
                </div>
                <div className="metric">
                  <dt>{to.slaCompliance}</dt>
                  <dd>{analytics.slaCompliancePct}%</dd>
                </div>
              </dl>
            </div>

            <div className="card">
              <h3 className="section-heading">{to.byCategory}</h3>
              <CategoryDonut
                categoryCounts={analytics.categoryCounts}
                total={analytics.totalTickets}
                labels={t.categories}
              />
            </div>

            <div className="card">
              <h3 className="section-heading">{to.bySeverity}</h3>
              <div className="bar-chart">
                {[5, 4, 3, 2, 1].map((sev) => {
                  const count = analytics.severityCounts[sev] || 0;
                  const pct =
                    analytics.totalTickets > 0
                      ? Math.round((count / analytics.totalTickets) * 100)
                      : 0;
                  return (
                    <div key={sev} className="bar-row">
                      <span className="bar-label">
                        {t.report.severityPrefix} {sev}
                      </span>
                      <div className="bar-track">
                        <div
                          className="bar-fill"
                          style={{
                            width: `${pct}%`,
                            background: getSeverityColor(sev, "open"),
                          }}
                        />
                      </div>
                      <strong className="bar-count">{count}</strong>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
