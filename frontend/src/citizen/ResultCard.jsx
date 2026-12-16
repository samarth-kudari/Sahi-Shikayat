import React from "react";
import { DangerChip, FakeFlagChip, SeverityMeter } from "../shared/Chips";
import { CheckCircleIcon, ClockIcon, MapIcon, RefreshIcon } from "../shared/icons";
import { formatTemplate, getText } from "../shared/i18n/index.js";
import { extractCitizenResultFields } from "./resultUtils";

/**
 * C4 Citizen Result Card: displays backend decision banner, category, 5-segment severity,
 * ticket chips, exact decision_reasons, soft fake_flags, SLA window, and reset CTA.
 */
export default function ResultCard({ data, lang = "en", onReportAnother, onOpenMap }) {
  const t = getText(lang);
  const info = extractCitizenResultFields(data);

  const bannerText =
    info.decision === "merge"
      ? t.citizen.decisionMerge
      : info.decision === "review"
        ? t.citizen.decisionReview
        : info.decision === "new"
          ? t.citizen.decisionNew
          : t.common.notAvailable;

  const bannerClass =
    info.decision === "review" ? "alert alert-warn" : "alert alert-teal";

  const categoryLabel = info.category
    ? t.categories[info.category] || info.category
    : t.common.notAvailable;

  const slaLine =
    Number.isFinite(Number(info.slaHours)) && Number(info.slaHours) > 0
      ? formatTemplate(t.common.slaDueHours, { h: info.slaHours })
      : t.common.notAvailable;

  return (
    <section className="card citizen-result-card" aria-live="polite">
      <div className={bannerClass} role="status">
        <div className="row-wrap">
          <CheckCircleIcon size={18} />
          <strong>{bannerText}</strong>
        </div>
      </div>

      <div className="result-summary-row">
        <div>
          <span className="muted result-field-label">{t.citizen.categoryHeading}</span>
          <h2 className="result-category-title">{categoryLabel}</h2>
        </div>
        <SeverityMeter severity={info.severity} danger={info.danger} lang={lang} />
      </div>

      <div className="row-wrap">
        <span className="chip">
          {info.ticketId != null
            ? formatTemplate(t.citizen.ticketIdChip, { id: info.ticketId })
            : t.common.notAvailable}
        </span>
        <span className="chip chip-teal">
          {info.reportCount != null
            ? formatTemplate(t.common.reportsCount, { n: info.reportCount })
            : t.common.notAvailable}
        </span>
        <DangerChip danger={info.danger} lang={lang} />
      </div>

      <div className="result-sla-line">
        <ClockIcon size={16} />
        <span>{slaLine}</span>
      </div>

      <div className="result-section">
        <h3 className="result-section-heading">{t.citizen.whyTitle}</h3>
        {info.decisionReasons.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            {t.common.notAvailable}
          </p>
        ) : (
          <ul className="why-list">
            {info.decisionReasons.map((reason, idx) => (
              <li key={idx}>{reason}</li>
            ))}
          </ul>
        )}
      </div>

      {info.fakeFlags.length > 0 && (
        <div className="result-section">
          <h3 className="result-section-heading">{t.citizen.flagsTitle}</h3>
          <div className="flag-soft-list">
            {info.fakeFlags.map((flag, idx) => (
              <FakeFlagChip
                key={`${flag?.code || idx}-${idx}`}
                code={typeof flag === "string" ? flag : flag?.code}
                reason={typeof flag === "object" ? flag?.reason : ""}
                softCitizenMode={true}
                lang={lang}
              />
            ))}
          </div>
        </div>
      )}

      <div className="result-actions">
        <button
          type="button"
          className="btn btn-teal btn-full"
          onClick={onReportAnother}
        >
          <RefreshIcon size={18} />
          <span>{t.citizen.reportAnother}</span>
        </button>
        {onOpenMap && (
          <button
            type="button"
            className="btn btn-outline btn-full"
            onClick={onOpenMap}
          >
            <MapIcon size={18} />
            <span>{t.citizen.tabMap}</span>
          </button>
        )}
      </div>
    </section>
  );
}
