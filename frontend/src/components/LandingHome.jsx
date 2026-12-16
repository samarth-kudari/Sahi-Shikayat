import React, { useEffect, useState } from "react";
import { computeAnalytics, fetchTickets, resolveAssetUrl } from "../api";
import { getText } from "../i18n";
import BeforeAfterSlider from "./BeforeAfterSlider";
import { AlertIcon, CameraIcon, PinIcon, ShieldCityIcon } from "./Icons";

/**
 * Landing / Home screen with Midnight Navy hero, realistic civic visuals,
 * live database KPI cards, 4-stage pipeline overview, and recent issues.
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
              className="btn btn-teal btn-cta-glow"
              onClick={() => onNavigate("report")}
            >
              <CameraIcon size={18} />
              <span>{th.ctaReport}</span>
            </button>
            <button
              type="button"
              className="btn btn-hero-ghost"
              onClick={() => onNavigate("track")}
            >
              <span>{th.ctaTrack}</span>
            </button>
          </div>
        </div>

        <div className="hero-visual">
          <div className="hero-photo-card">
            <img
              src="/images/hero-civic-street.jpg"
              alt="Monsoon street hazard monitoring with civic barricades"
              className="hero-photo-img"
              width="960"
              height="540"
              fetchPriority="high"
            />
            <div className="hero-photo-overlay">
              <div className="hero-mock-row">
                <PinIcon size={15} />
                <span>50 m Smart Dedupe</span>
              </div>
              <div className="hero-mock-row is-danger">
                <span className="pulse-dot" aria-hidden="true" />
                <AlertIcon size={15} />
                <span>4h Danger SLA Priority</span>
              </div>
              <div className="hero-mock-row is-ok">
                <ShieldCityIcon size={15} />
                <span>EXIF + pHash Evidence</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section aria-label={th.statsCaption}>
        <div className="kpi-grid">
          <button
            type="button"
            className="card kpi-card kpi-interactive"
            onClick={() => onNavigate("map")}
          >
            <span className="kpi-label">{th.kpiTotalReports}</span>
            <strong className="kpi-value">{metrics.totalReports}</strong>
          </button>
          <button
            type="button"
            className="card kpi-card kpi-interactive"
            onClick={() => onNavigate("map")}
          >
            <span className="kpi-label">{th.kpiActiveUnique}</span>
            <strong className="kpi-value">{metrics.activeUnique}</strong>
          </button>
          <button
            type="button"
            className="card kpi-card kpi-danger kpi-interactive"
            onClick={() => onNavigate("officer")}
          >
            <span className="kpi-label">{th.kpiCritical}</span>
            <strong className="kpi-value">{metrics.criticalCount}</strong>
          </button>
          <button
            type="button"
            className="card kpi-card kpi-teal kpi-interactive"
            onClick={() => onNavigate("officer")}
          >
            <span className="kpi-label">{th.kpiMerged}</span>
            <strong className="kpi-value">{metrics.duplicatesMerged}</strong>
          </button>
          <button
            type="button"
            className="card kpi-card kpi-ok kpi-interactive kpi-span-mobile"
            onClick={() => onNavigate("map")}
          >
            <span className="kpi-label">{th.kpiResolved}</span>
            <strong className="kpi-value">{metrics.resolvedCount}</strong>
          </button>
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
            <span className="how-step-badge">01</span>
            <h4>{th.step1Title}</h4>
            <p className="muted">{th.step1Desc}</p>
          </div>
          <div className="how-card">
            <span className="how-step-badge">02</span>
            <h4>{th.step2Title}</h4>
            <p className="muted">{th.step2Desc}</p>
          </div>
          <div className="how-card">
            <span className="how-step-badge">03</span>
            <h4>{th.step3Title}</h4>
            <p className="muted">{th.step3Desc}</p>
          </div>
          <div className="how-card">
            <span className="how-step-badge">04</span>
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
          <div className="skeleton-grid" aria-label={t.loadingScreen}>
            <div className="skeleton-card" />
            <div className="skeleton-card" />
          </div>
        ) : highlighted.length === 0 ? (
          <div className="empty-showcase">
            <div className="empty-showcase-media">
              <img
                src="/images/civic-resolved-road.jpg"
                alt="Clean repaired urban street after civic maintenance"
                className="empty-showcase-img"
                width="960"
                height="720"
                loading="lazy"
              />
            </div>
            <div className="empty-showcase-copy">
              <p className="muted">{th.recentEmpty}</p>
              <div className="hero-actions">
                <button
                  type="button"
                  className="btn btn-teal btn-compact"
                  onClick={() => onNavigate("report")}
                >
                  <CameraIcon size={16} />
                  <span>{th.ctaReport}</span>
                </button>
                {onRunDemo && (
                  <button
                    type="button"
                    className="btn btn-demo btn-compact"
                    onClick={onRunDemo}
                  >
                    {t.runDemo}
                  </button>
                )}
              </div>
            </div>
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
