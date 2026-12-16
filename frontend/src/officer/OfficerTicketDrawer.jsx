import React, { useEffect, useState } from "react";
import { ApiError, fetchTicketDetail, resolveAssetUrl } from "../shared/api";
import { DangerChip, FakeFlagChip, SeverityMeter, StatusChip } from "../shared/Chips";
import { ClockIcon } from "../shared/icons";
import { formatTemplate, getText } from "../shared/i18n/index.js";
import { useSlaCountdown } from "../shared/useSlaCountdown";
import BeforeAfterSlider from "./BeforeAfterSlider";
import { extractReviewFlags, extractReviewReasons } from "./officerUtils";

/**
 * Officer quick-inspect slide-over drawer so ward officers can inspect photos,
 * citizen notes, fake-photo soft flags, and triage reasons without leaving the queue.
 */
export default function OfficerTicketDrawer({ ticketSummary, lang = "en", onClose }) {
  const t = getText(lang);
  const tc = t.citizen;
  const to = t.officer;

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

  const active = detail || ticketSummary || {};
  const slaDue = active.sla_due || active.sla_deadline;
  const sla = useSlaCountdown(slaDue, active.status, lang);
  const categoryLabel = active.category
    ? t.categories[active.category] || active.category
    : t.common.notAvailable;
  const beforeUrl = resolveAssetUrl(active.primary_photo_url);
  const afterUrl = resolveAssetUrl(active.after_photo_url);
  const reasons = extractReviewReasons(active);
  const flags = extractReviewFlags(active);
  const reports = Array.isArray(active.reports) ? active.reports : [];

  return (
    <div className="officer-drawer-backdrop" onClick={onClose}>
      <aside
        className="card officer-inspector-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={formatTemplate(to.inspectTitle, { id: active.id ?? "" })}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="row-between">
          <div>
            <span className="muted" style={{ fontSize: "0.78rem", fontWeight: 700 }}>
              {formatTemplate(to.inspectTitle, { id: active.id ?? "" })}
            </span>
            <h3 className="drawer-title">{categoryLabel}</h3>
          </div>
          <button type="button" className="btn btn-outline" onClick={onClose}>
            {tc.close}
          </button>
        </div>

        <div className="row-wrap">
          <DangerChip danger={Boolean(active.danger)} lang={lang} />
          <StatusChip status={active.status} lang={lang} />
          <span className="chip chip-teal">
            {active.report_count != null
              ? formatTemplate(t.common.reportsCount, { n: active.report_count })
              : t.common.notAvailable}
          </span>
        </div>

        <div className="row-between row-wrap">
          <SeverityMeter severity={active.severity} danger={Boolean(active.danger)} lang={lang} />
          <span className={`sla-cell ${sla.breached ? "is-breached" : ""}`}>
            <ClockIcon size={16} />
            <span>{sla.label}</span>
          </span>
        </div>

        {loading && <div className="skeleton-block" style={{ height: "90px" }} />}
        {error && (
          <p className="alert alert-danger" role="alert" style={{ margin: 0 }}>
            {error}
          </p>
        )}

        {beforeUrl && afterUrl ? (
          <BeforeAfterSlider beforeUrl={beforeUrl} afterUrl={afterUrl} lang={lang} />
        ) : (
          <div className="inspector-photo-grid">
            <div className="inspector-photo-tile">
              <span className="inspector-photo-label">{tc.drawerBefore}</span>
              {beforeUrl ? (
                <img
                  src={beforeUrl}
                  alt={tc.beforeAlt}
                  className="inspector-photo-img"
                  loading="lazy"
                />
              ) : (
                <div className="inspector-photo-placeholder">{t.common.notAvailable}</div>
              )}
            </div>
            <div className="inspector-photo-tile">
              <span className="inspector-photo-label">{tc.drawerAfter}</span>
              <div className="inspector-photo-placeholder">{tc.drawerAfterPending}</div>
            </div>
          </div>
        )}

        {flags.length > 0 && (
          <div className="result-section">
            <h4 className="section-mini-title">{tc.flagsTitle}</h4>
            <div className="flag-list">
              {flags.map((f, idx) => (
                <FakeFlagChip key={`${f.code}-${idx}`} flag={f} lang={lang} />
              ))}
            </div>
          </div>
        )}

        {reasons.length > 0 && (
          <div className="result-section">
            <h4 className="section-mini-title">{to.inspectReasonsTitle}</h4>
            <ul className="reason-list">
              {reasons.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
          </div>
        )}

        {reports.length > 0 && (
          <div className="result-section">
            <h4 className="section-mini-title">
              {formatTemplate(to.inspectReportsTitle, { n: reports.length })}
            </h4>
            <div className="inspector-reports-list">
              {reports.map((rep) => {
                const noteText = rep.note_en || rep.note_raw || to.inspectNoNote;
                return (
                  <div key={rep.id} className="inspector-report-item">
                    <div className="row-between">
                      <span className="mono" style={{ fontSize: "0.78rem", fontWeight: 700 }}>
                        Report #{rep.id}
                      </span>
                      {rep.language && <span className="chip">{rep.language}</span>}
                    </div>
                    <p style={{ margin: "4px 0 0", fontSize: "0.86rem" }}>{noteText}</p>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
