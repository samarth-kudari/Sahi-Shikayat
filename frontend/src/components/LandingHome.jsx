import React, { useEffect, useState } from "react";
import { computeAnalytics, fetchTickets, resolveAssetUrl } from "../api";
import { getText } from "../i18n";
import BeforeAfterSlider from "./BeforeAfterSlider";
import { AlertIcon, PinIcon, ShieldCityIcon } from "./Icons";

/**
 * Landing / Home screen with Midnight Navy hero, live database KPI cards,
 * 4-stage pipeline overview, and recently tracked/resolved issues.
 */
export default function LandingHome({
  lang = "en",
  refreshSignal = 0,
  onNavigate,
  onTicketsLoaded,
  onRunDemo,
}) {
  const t = getText(lang);
  const th = t.home;

  const [tickets, setTickets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    fetchTickets()
      .then((data) => {
        if (!cancelled) {
          setTickets(data);
          if (onTicketsLoaded) onTicketsLoaded(data);
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err.message || "Could not load live stats.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [onTicketsLoaded, refreshSignal]);

  const metrics = computeAnalytics(tickets);
  const highlighted = tickets.slice(0, 4);

  return (
    <div className="home-screen">
      <section className="hero-banner">
        <div className="hero-content">
          <p className="hero-eyebrow">
            <ShieldCityIcon size={16} /> {th.eyebrow}
          </p>
          <h2 className="hero-title">{th.heroTitle}</h2>
          <p className="hero-body">{th.heroBody}</p>
          <div className="hero-actions">
            <button
              type="button"
              className="btn btn-teal"
              onClick={() => onNavigate("report")}
            >
              {th.ctaReport}
            </button>
            <button
              type="button"
              className="btn btn-hero-ghost"
              onClick={() => onNavigate("track")}
            >
              {th.ctaTrack}
            </button>
          </div>
        </div>
        <div className="hero-visual" aria-hidden="true">
          <div className="hero-mock-card">
            <div className="hero-mock-row">
              <PinIcon size={16} />
              <span>50 m Smart Dedupe</span>
            </div>
            <div className="hero-mock-row is-danger">
              <AlertIcon size={16} />
              <span>4h Danger SLA Priority</span>
            </div>
            <div className="hero-mock-row is-ok">
              <ShieldCityIcon size={16} />
              <span>EXIF + pHash Evidence</span>
            </div>
          </div>
        </div>
      </section>

      <section aria-label={th.statsCaption}>
        <div className="kpi-grid">
          <div className="card kpi-card">
            <span className="kpi-label">{th.kpiTotalReports}</span>
            <strong className="kpi-value">{metrics.totalReports}</strong>
          </div>
          <div className="card kpi-card">
            <span className="kpi-label">{th.kpiActiveUnique}</span>
            <strong className="kpi-value">{metrics.activeUnique}</strong>
          </div>
          <div className="card kpi-card kpi-danger">
            <span className="kpi-label">{th.kpiCritical}</span>
            <strong className="kpi-value">{metrics.criticalCount}</strong>
          </div>
          <div className="card kpi-card kpi-teal">
            <span className="kpi-label">{th.kpiMerged}</span>
            <strong className="kpi-value">{metrics.duplicatesMerged}</strong>
          </div>
          <div className="card kpi-card kpi-ok">
            <span className="kpi-label">{th.kpiResolved}</span>
            <strong className="kpi-value">{metrics.resolvedCount}</strong>
          </div>
        </div>
        <p className="muted stats-caption">{th.statsCaption}</p>
      </section>

      {error && (
        <p className="alert alert-warn" role="alert">
          {error}
        </p>
      )}

      <section className="card how-section">
        <h3 className="section-heading">{th.howTitle}</h3>
        <div className="how-grid">
          <div className="how-card">
            <h4>{th.step1Title}</h4>
            <p className="muted">{th.step1Desc}</p>
          </div>
          <div className="how-card">
            <h4>{th.step2Title}</h4>
            <p className="muted">{th.step2Desc}</p>
          </div>
          <div className="how-card">
            <h4>{th.step3Title}</h4>
            <p className="muted">{th.step3Desc}</p>
          </div>
          <div className="how-card">
            <h4>{th.step4Title}</h4>
            <p className="muted">{th.step4Desc}</p>
          </div>
        </div>
      </section>

      <section className="card">
        <div className="row-between wrap-row">
          <h3 className="section-heading">{th.recentTitle}</h3>
          <button
            type="button"
            className="btn btn-link"
            onClick={() => onNavigate("map")}
          >
            {t.tabMap} &rarr;
          </button>
        </div>

        {loading ? (
          <p className="muted">{t.loadingScreen}</p>
        ) : highlighted.length === 0 ? (
          <div className="empty-state">
            <p className="muted">{th.recentEmpty}</p>
            {onRunDemo && (
              <button type="button" className="btn btn-demo btn-compact" onClick={onRunDemo}>
                {t.runDemo}
              </button>
            )}
          </div>
        ) : (
          <div className="recent-grid">
            {highlighted.map((tk) => (
              <article key={tk.id} className="recent-item">
                <div className="row-between">
                  <strong>{t.categories[tk.category] || tk.category}</strong>
                  <span className={`badge badge-status-${tk.status}`}>
                    {t.statuses[tk.status] || tk.status}
                  </span>
                </div>
                {tk.title && <p className="muted recent-title">{tk.title}</p>}
                {(tk.primary_photo_url || tk.after_photo_url) && (
                  <BeforeAfterSlider
                    lang={lang}
                    beforeUrl={resolveAssetUrl(tk.primary_photo_url)}
                    afterUrl={resolveAssetUrl(tk.after_photo_url)}
                  />
                )}
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
