import React, { useState } from "react";
import { ApiError, patchTicket } from "../shared/api";
import { DangerChip, SeverityMeter, StatusChip } from "../shared/Chips";
import { ClockIcon, RefreshIcon } from "../shared/icons";
import { formatTemplate, getText } from "../shared/i18n/index.js";
import { useSlaCountdown } from "../shared/useSlaCountdown";
import OfficerTicketDrawer from "./OfficerTicketDrawer";
import {
  filterPriorityQueue,
  getDisplayPriorityScore,
  isTicketBreached,
  sortPriorityQueue,
} from "./officerUtils";

const STATUS_FLOW = ["open", "assigned", "in_progress", "resolved"];

function LiveSlaCell({ slaDue, status, lang }) {
  const sla = useSlaCountdown(slaDue, status, lang);
  return (
    <span className={`sla-cell ${sla.breached ? "is-breached" : ""}`}>
      <ClockIcon size={14} />
      <span>{sla.label}</span>
    </span>
  );
}

/**
 * O2 + O3 + O4: Priority Queue sorted by priority_score descending with danger pinned on top,
 * live SLA countdowns (red + BREACHED when overdue), and open -> assigned -> in_progress -> resolved actions.
 */
export default function PriorityQueuePage({
  tickets = [],
  loading = false,
  error = "",
  lang = "en",
  onReload,
  onResolveRequest,
}) {
  const t = getText(lang);
  const to = t.officer;

  const [busyId, setBusyId] = useState(null);
  const [actionError, setActionError] = useState("");
  const [query, setQuery] = useState("");
  const [filterMode, setFilterMode] = useState("all");
  const [inspectedTicket, setInspectedTicket] = useState(null);

  const queue = sortPriorityQueue(tickets);
  const dangerTotal = queue.filter((tk) => Boolean(tk.danger)).length;
  const breachedTotal = queue.filter((tk) => isTicketBreached(tk)).length;
  const visibleQueue = filterPriorityQueue(queue, { query, filterMode });

  const handleStatusClick = async (ticket, nextStatus) => {
    if (nextStatus === "resolved" && onResolveRequest) {
      onResolveRequest(ticket);
      return;
    }
    setActionError("");
    setBusyId(ticket.id);
    try {
      await patchTicket(ticket.id, { status: nextStatus });
      if (onReload) await onReload();
    } catch (err) {
      if (err instanceof ApiError && (err.code === "RATE_LIMIT" || err.code === "TIMEOUT")) {
        setActionError(t.errors.rateLimitOrTimeout);
      } else if (err instanceof ApiError && err.code === "OFFLINE") {
        setActionError(t.errors.offline);
      } else {
        setActionError(err?.message || t.errors.offline);
      }
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="card officer-queue-card">
      <div className="row-between row-wrap" style={{ marginBottom: "12px" }}>
        <h2 style={{ margin: 0, fontSize: "1.15rem", fontWeight: 800 }}>
          {formatTemplate(to.navQueue, { n: queue.length })}
        </h2>
        <button type="button" className="btn btn-outline" onClick={onReload} disabled={loading}>
          <RefreshIcon size={16} />
          <span>{t.common.refresh}</span>
        </button>
      </div>

      <div className="officer-filter-bar">
        <div className="officer-filter-pills" role="group" aria-label={to.navQueue}>
          <button
            type="button"
            className={`filter-pill-btn ${filterMode === "all" ? "is-active" : ""}`}
            onClick={() => setFilterMode("all")}
          >
            {formatTemplate(to.filterAll, { n: queue.length })}
          </button>
          <button
            type="button"
            className={`filter-pill-btn ${filterMode === "danger" ? "is-active is-danger" : ""}`}
            onClick={() => setFilterMode("danger")}
          >
            {formatTemplate(to.filterDanger, { n: dangerTotal })}
          </button>
          <button
            type="button"
            className={`filter-pill-btn ${filterMode === "breached" ? "is-active is-danger" : ""}`}
            onClick={() => setFilterMode("breached")}
          >
            {formatTemplate(to.filterBreached, { n: breachedTotal })}
          </button>
        </div>
        <input
          type="search"
          className="officer-search-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={to.searchPlaceholder}
          aria-label={to.searchPlaceholder}
        />
      </div>

      {(error || actionError) && (
        <div className="alert alert-danger" role="alert" style={{ marginBottom: "12px" }}>
          {actionError || error}
        </div>
      )}

      {loading && queue.length === 0 ? (
        <div className="officer-skeleton-stack" aria-label={t.common.loading}>
          <div className="skeleton-block" />
          <div className="skeleton-block" />
          <div className="skeleton-block" />
        </div>
      ) : queue.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>
          {to.emptyQueue}
        </p>
      ) : visibleQueue.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>
          {to.emptyFiltered}
        </p>
      ) : (
        <div className="officer-table-wrap" role="region" tabIndex={0} aria-label={to.queueTableLabel}>
          <table className="officer-table">
            <thead>
              <tr>
                <th>{to.colScore}</th>
                <th>{to.colIssue}</th>
                <th>{to.colReports}</th>
                <th>{to.colSeverity}</th>
                <th>{to.colSla}</th>
                <th>{to.colAction}</th>
              </tr>
            </thead>
            <tbody>
              {visibleQueue.map((tk) => {
                const score = getDisplayPriorityScore(tk);
                const categoryLabel = tk.category
                  ? t.categories[tk.category] || tk.category
                  : t.common.notAvailable;
                const slaDue = tk.sla_due || tk.sla_deadline;
                const breached = isTicketBreached(tk);
                const rowClass = [
                  tk.danger ? "is-danger-row" : "",
                  breached ? "is-breached-row" : "",
                ]
                  .filter(Boolean)
                  .join(" ");

                return (
                  <tr key={tk.id} className={rowClass}>
                    <td className="mono" data-label={to.colScore} style={{ fontWeight: 800 }}>
                      {score !== null ? score : t.common.notAvailable}
                    </td>
                    <td data-label={to.colIssue}>
                      <div className="officer-issue-cell">
                        <div className="row-wrap">
                          <strong>
                            #{tk.id} {categoryLabel}
                          </strong>
                          <DangerChip danger={Boolean(tk.danger)} lang={lang} />
                          <StatusChip status={tk.status} lang={lang} />
                        </div>
                        {tk.title && <span className="muted">{tk.title}</span>}
                      </div>
                    </td>
                    <td className="mono" data-label={to.colReports}>
                      {tk.report_count != null
                        ? formatTemplate(t.common.reportsCount, { n: tk.report_count })
                        : t.common.notAvailable}
                    </td>
                    <td data-label={to.colSeverity}>
                      <SeverityMeter
                        severity={tk.severity}
                        danger={Boolean(tk.danger)}
                        lang={lang}
                      />
                    </td>
                    <td data-label={to.colSla}>
                      <LiveSlaCell slaDue={slaDue} status={tk.status} lang={lang} />
                    </td>
                    <td data-label={to.colAction}>
                      <div className="status-btn-row" role="group" aria-label={`Status for #${tk.id}`}>
                        <button
                          type="button"
                          className="status-pill-btn"
                          onClick={() => setInspectedTicket(tk)}
                        >
                          {to.inspectBtn}
                        </button>
                        {STATUS_FLOW.map((st) => {
                          const isActive = tk.status === st;
                          return (
                            <button
                              key={st}
                              type="button"
                              className={`status-pill-btn ${isActive ? "is-active" : ""}`}
                              disabled={busyId === tk.id || isActive}
                              onClick={() => handleStatusClick(tk, st)}
                            >
                              {t.statuses[st] || st}
                            </button>
                          );
                        })}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {inspectedTicket && (
        <OfficerTicketDrawer
          ticketSummary={inspectedTicket}
          lang={lang}
          onClose={() => setInspectedTicket(null)}
        />
      )}
    </section>
  );
}
