import React from "react";
import { resolveAssetUrl } from "../shared/api";
import { StatusChip } from "../shared/Chips";
import { formatTemplate, getText } from "../shared/i18n/index.js";
import BeforeAfterSlider from "./BeforeAfterSlider";

/**
 * O5: Officer Resolved view showing resolved tickets and Before/After photo slider.
 */
export default function ResolvedPage({ tickets = [], loading = false, lang = "en" }) {
  const t = getText(lang);
  const to = t.officer;
  const resolvedList = (Array.isArray(tickets) ? tickets : []).filter(
    (tk) => tk && tk.status === "resolved"
  );

  return (
    <section className="card">
      <h2 style={{ margin: "0 0 12px", fontSize: "1.15rem", fontWeight: 800 }}>
        {to.navResolved} ({resolvedList.length})
      </h2>

      {loading && resolvedList.length === 0 ? (
        <div className="officer-skeleton-stack">
          <div className="skeleton-block" />
          <div className="skeleton-block" />
        </div>
      ) : resolvedList.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>
          {to.emptyResolved}
        </p>
      ) : (
        <div className="resolved-grid">
          {resolvedList.map((tk) => (
            <article key={tk.id} className="resolved-card">
              <div className="row-between row-wrap">
                <strong>
                  #{tk.id} {t.categories[tk.category] || tk.category || t.common.notAvailable}
                </strong>
                <StatusChip status={tk.status} lang={lang} />
              </div>
              {tk.title && <p className="muted" style={{ margin: 0 }}>{tk.title}</p>}
              {tk.resolution_note && (
                <p style={{ margin: 0, fontSize: "0.86rem" }}>{tk.resolution_note}</p>
              )}
              <span className="muted" style={{ fontSize: "0.82rem" }}>
                {tk.report_count != null
                  ? formatTemplate(t.common.reportsCount, { n: tk.report_count })
                  : t.common.notAvailable}
              </span>
              <BeforeAfterSlider
                beforeUrl={resolveAssetUrl(tk.primary_photo_url)}
                afterUrl={resolveAssetUrl(tk.after_photo_url)}
                lang={lang}
              />
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
