import React, { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { computeDedupStats, fetchTickets, runDemoScenario } from "./api";
import { ShieldCityIcon } from "./components/Icons";
import LandingHome from "./components/LandingHome";
import ReportForm from "./components/ReportForm";
import ResultCard from "./components/ResultCard";
import { SUPPORTED_LANGUAGES, formatTemplate, getText } from "./i18n";

// Lazy-load heavy views so initial mobile 4G load stays fast.
const TrackIssue = lazy(() => import("./components/TrackIssue"));
const PublicMap = lazy(() => import("./components/PublicMap"));
const OfficerDashboard = lazy(() => import("./components/OfficerDashboard"));
const ReviewQueue = lazy(() => import("./components/ReviewQueue"));

export default function App() {
  const [lang, setLang] = useState("en"); // "en" | "hi" | "kn"
  const [largeText, setLargeText] = useState(false);
  const [screen, setScreen] = useState("home"); // "home" | "report" | "track" | "map" | "officer" | "review"
  const [reportResult, setReportResult] = useState(null);
  const [stats, setStats] = useState({ totalReports: 0, totalTickets: 0 });
  const [demoRunning, setDemoRunning] = useState(false);
  const [demoError, setDemoError] = useState("");
  const [mapRefreshTick, setMapRefreshTick] = useState(0);

  const t = getText(lang);
  const isWide = screen !== "report" && screen !== "track";

  const refreshStats = useCallback(async () => {
    try {
      const tickets = await fetchTickets();
      setStats(computeDedupStats(tickets));
    } catch {
      // Screens handle their own fetch error UI.
    }
  }, []);

  useEffect(() => {
    refreshStats();
  }, [refreshStats]);

  const handleTicketsLoaded = useCallback((tickets) => {
    setStats(computeDedupStats(tickets));
  }, []);

  const handleRunDemo = async () => {
    setDemoRunning(true);
    setDemoError("");
    try {
      const result = await runDemoScenario();
      if (
        result &&
        Number.isFinite(Number(result.reports_created)) &&
        Number.isFinite(Number(result.tickets_created))
      ) {
        setStats({
          totalReports: Number(result.reports_created),
          totalTickets: Number(result.tickets_created),
        });
      } else {
        await refreshStats();
      }
      setScreen("map");
      setMapRefreshTick((n) => n + 1);
    } catch (err) {
      setDemoError(err.message || "Could not run demo scenario.");
    } finally {
      setDemoRunning(false);
    }
  };

  const navItems = [
    { id: "home", label: t.tabHome },
    { id: "report", label: t.tabReport },
    { id: "track", label: t.tabTrack },
    { id: "map", label: t.tabMap },
    { id: "officer", label: t.tabOfficer },
    { id: "review", label: t.tabReview },
  ];

  return (
    <div className={`app-shell ${isWide ? "app-shell-wide" : ""} ${largeText ? "is-large-text" : ""}`}>
      <header className="app-header">
        <button
          type="button"
          className="brand brand-btn"
          onClick={() => setScreen("home")}
        >
          <span className="brand-badge">
            <ShieldCityIcon size={20} />
          </span>
          <div>
            <h1>{t.appTitle}</h1>
            <p className="subtitle">{t.appSubtitle}</p>
          </div>
        </button>

        <div className="header-controls">
          <button
            type="button"
            className={`a11y-btn ${largeText ? "is-active" : ""}`}
            onClick={() => setLargeText((v) => !v)}
            title="Toggle large accessible text"
            aria-pressed={largeText}
          >
            {t.largeText}
          </button>
          <div className="lang-toggle" role="group" aria-label="Language toggle">
            {SUPPORTED_LANGUAGES.map((opt) => (
              <button
                key={opt.code}
                type="button"
                className={`lang-btn ${lang === opt.code ? "is-active" : ""}`}
                onClick={() => setLang(opt.code)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </header>

      <nav className="screen-tabs screen-tabs-6" aria-label="Primary navigation">
        {navItems.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`tab-btn ${screen === item.id ? "is-active" : ""}`}
            onClick={() => setScreen(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>

      <section className="demo-strip" aria-label="Demo controls and deduplication counter">
        <span className="counter-pill">
          {formatTemplate(t.demoCounter, {
            reports: stats.totalReports,
            tickets: stats.totalTickets,
          })}
        </span>
        <button
          type="button"
          className="btn btn-demo"
          onClick={handleRunDemo}
          disabled={demoRunning}
        >
          {demoRunning ? t.runningDemo : t.runDemo}
        </button>
      </section>

      {demoError && (
        <p className="alert alert-error demo-alert" role="alert">
          {demoError}
        </p>
      )}

      <main className="app-main">
        <Suspense fallback={<div className="card muted">{t.loadingScreen}</div>}>
          {screen === "home" ? (
            <LandingHome
              lang={lang}
              onNavigate={setScreen}
              onTicketsLoaded={handleTicketsLoaded}
              onRunDemo={handleRunDemo}
            />
          ) : screen === "map" ? (
            <PublicMap
              lang={lang}
              refreshSignal={mapRefreshTick}
              onTicketsLoaded={handleTicketsLoaded}
              onRunDemo={handleRunDemo}
            />
          ) : screen === "track" ? (
            <TrackIssue lang={lang} />
          ) : screen === "officer" ? (
            <OfficerDashboard
              lang={lang}
              onTicketsLoaded={handleTicketsLoaded}
              onRunDemo={handleRunDemo}
            />
          ) : screen === "review" ? (
            <ReviewQueue lang={lang} />
          ) : reportResult ? (
            <ResultCard
              lang={lang}
              result={reportResult}
              onReportAnother={() => setReportResult(null)}
            />
          ) : (
            <ReportForm
              lang={lang}
              onSuccess={(res) => {
                setReportResult(res);
                refreshStats();
              }}
            />
          )}
        </Suspense>
      </main>
    </div>
  );
}
