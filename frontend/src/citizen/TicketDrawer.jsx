import React, { useEffect, useState } from "react";
import { ApiError, fetchTicketDetail, resolveAssetUrl } from "../shared/api";
import { DangerChip, SeverityMeter, StatusChip } from "../shared/Chips";
import { ClockIcon } from "../shared/icons";
import { formatTemplate, getText } from "../shared/i18n/index.js";
import { useSlaCountdown } from "../shared/useSlaCountdown";
import { extractDrawerReasons } from "./mapUtils";

/**
 * C6: Read-only Ticket Drawer opened when a citizen taps a marker on the Public Map.
 * Shows category, status chip, "N reports", severity, live SLA time left, reasons,
 * and Before / After tiles ("pending" until uploaded). Zero officer actions.
 */
export default function TicketDrawer({ ticketSummary, lang = "en", onClose }) {
  const t = getText(lang);
  const tc = t.citizen;

  const [detail, setDetail] = useState(ticketSummary);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    setDetail(ticketSummary);
    if (!ticketSummary?.id) return undefined;

    let cancelled = false;
    setLoading(true);
    setError("");
    fetchTicketDetail(ticketSummary.id)
      .then((data) => {
        if (!cancelled && data) setDetail(data);
      })
      .catch((err) => {
        if (!cancelled) {
          if (err instanceof ApiError && (err.code === "RATE_LIMIT" || err.code === "TIMEOUT")) {
            setError(t.errors.rateLimitOrTimeout);
          } else if (err instanceof ApiError && err.code === "OFFLINE") {
            setError(t.errors.offline);
          } else {
            setError(err?.message || t.common.notAvailable);
          }
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [ticketSummary, t.common.notAvailable, t.errors.offline, t.errors.rateLimitOrTimeout]);

  useEffect(() => {
    const onKeyDown = (ev) => {
      if (ev.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const activeTicket = detail || ticketSummary || {};
  const slaDue = activeTicket.sla_due || activeTicket.sla_deadline;
  const sla = useSlaCountdown(slaDue, activeTicket.status, lang);

  const categoryLabel = activeTicket.category
    ? t.categories[activeTicket.category] || activeTicket.category
    : t.common.notAvailable;
  const reportCount = activeTicket.report_count;
  const reasons = extractDrawerReasons(activeTicket);
  const beforeUrl = resolveAssetUrl(activeTicket.primary_photo_url);
  const afterUrl = resolveAssetUrl(activeTicket.after_photo_url);

  return (
    <div className="citizen-drawer-backdrop" onClick={onClose}>
      <aside
        className="card citizen-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={categoryLabel}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="row-between">
          <div>
            <span className="muted" style={{ fontSize: "0.78rem", fontWeight: 700 }}>
              {activeTicket.id != null
                ? formatTemplate(tc.ticketIdChip, { id: activeTicket.id })
                : t.common.notAvailable}
            </span>
            <h3 className="drawer-title">{categoryLabel}</h3>
          </div>
          <button type="button" className="btn btn-outline" onClick={onClose}>
            {tc.close}
          </button>
        </div>

        <div className="row-wrap">
          <StatusChip status={activeTicket.status} lang={lang} />
          <span className="chip chip-teal">
            {reportCount != null
              ? formatTemplate(t.common.reportsCount, { n: reportCount })
              : t.common.notAvailable}
          </span>
          <DangerChip danger={Boolean(activeTicket.danger)} lang={lang} />
        </div>

        <div className="row-between row-wrap">
          <SeverityMeter
            severity={activeTicket.severity}
            danger={Boolean(activeTicket.danger)}
            lang={lang}
          />
          <span className={`drawer-sla ${sla.breached ? "is-breached" : ""}`}>
            <ClockIcon size={15} />
            <span>{sla.label}</span>
          </span>
        </div>

        {error && <p className="alert alert-warn" role="alert">{error}</p>}

        <div className="drawer-section">
          <h4 className="result-section-heading">{tc.drawerReasons}</h4>
          {loading && reasons.length === 0 ? (
            <div className="skeleton-block" style={{ height: "48px" }} />
          ) : reasons.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>{t.common.notAvailable}</p>
          ) : (
            <ul className="why-list">
              {reasons.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
          )}
        </div>

        <div className="before-after-tiles">
          <div className="tile-box">
            <span className="tile-label">{tc.drawerBefore}</span>
            {beforeUrl ? (
              <img src={beforeUrl} alt={tc.beforeAlt} className="tile-img" loading="lazy" />
            ) : (
              <div className="tile-placeholder muted">{t.common.notAvailable}</div>
            )}
          </div>
          <div className="tile-box">
            <span className="tile-label">{tc.drawerAfter}</span>
            {afterUrl ? (
              <img src={afterUrl} alt={tc.afterAlt} className="tile-img" loading="lazy" />
            ) : (
              <div className="tile-placeholder muted">{tc.drawerAfterPending}</div>
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}
