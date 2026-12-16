import React, { useState } from "react";
import { ApiError, patchTicket } from "../shared/api";
import { DangerChip, SeverityMeter, StatusChip } from "../shared/Chips";
import { ClockIcon } from "../shared/icons";
import { formatTemplate, getText } from "../shared/i18n/index.js";
import { useSlaCountdown } from "../shared/useSlaCountdown";
import { getDisplayPriorityScore, sortPriorityQueue } from "./officerUtils";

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

  const queue = sortPriorityQueue(tickets);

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
          {t.common.retry}
        </button>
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
      ) : (
        <div className="officer-table-wrap">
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
              {queue.map((tk) => {
                const score = getDisplayPriorityScore(tk);
                const categoryLabel = tk.category
                  ? t.categories[tk.category] || tk.category
                  : t.common.notAvailable;
                const slaDue = tk.sla_due || tk.sla_deadline;

                return (
                  <tr key={tk.id} className={tk.danger ? "is-danger-row" : ""}>
                    <td className="mono" style={{ fontWeight: 800 }}>
                      {score !== null ? score : t.common.notAvailable}
                    </td>
                    <td>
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
                    <td>
                      {tk.report_count != null
                        ? formatTemplate(t.common.reportsCount, { n: tk.report_count })
                        : t.common.notAvailable}
                    </td>
                    <td>
                      <SeverityMeter
                        severity={tk.severity}
                        danger={Boolean(tk.danger)}
                        lang={lang}
                      />
                    </td>
                    <td>
                      <LiveSlaCell slaDue={slaDue} status={tk.status} lang={lang} />
                    </td>
                    <td>
                      <div className="status-btn-row" role="group" aria-label={`Status for #${tk.id}`}>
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
    </section>
  );
}
