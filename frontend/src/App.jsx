import React, { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { computeDedupStats, fetchTickets, runDemoScenario } from "./api";
import ReportForm from "./components/ReportForm";
import ResultCard from "./components/ResultCard";
import { formatTemplate, getText } from "./i18n";

// Lazy-load secondary screens so initial mobile 4G load only downloads the citizen report view.
const PublicMap = lazy(() => import("./components/PublicMap"));
const OfficerDashboard = lazy(() => import("./components/OfficerDashboard"));
const ReviewQueue = lazy(() => import("./components/ReviewQueue"));

export default function App() {
  const [lang, setLang] = useState("en"); // "en" | "hi"
  const [screen, setScreen] = useState("report"); // "report" | "map" | "officer" | "review"
  const [reportResult, setReportResult] = useState(null);
  const [stats, setStats] = useState({ totalReports: 0, totalTickets: 0 });
  const [demoRunning, setDemoRunning] = useState(false);
  const [demoError, setDemoError] = useState("");
  const [mapRefreshTick, setMapRefreshTick] = useState(0);

  const t = getText(lang);
  const isWide = screen !== "report";

  const refreshStats = useCallback(async () => {
    try {
      const tickets = await fetchTickets();
      setStats(computeDedupStats(tickets));
    } catch {
      // Non-blocking background counter fetch; screens display their own error states.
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

  return (
    <div className={`app-shell ${isWide ? "app-shell-wide" : ""}`}>
      <header className="app-header">
        <div className="brand">
          <span className="brand-dot" aria-hidden="true" />
          <div>
            <h1>{t.appTitle}</h1>
            <p className="subtitle">{t.appSubtitle}</p>
          </div>
        </div>

        <div className="header-controls">
          <div className="lang-toggle" role="group" aria-label="Language toggle">
            <button
              type="button"
              className={`lang-btn ${lang === "en" ? "is-active" : ""}`}
              onClick={() => setLang("en")}
            >
              EN
            </button>
            <button
              type="button"
              className={`lang-btn ${lang === "hi" ? "is-active" : ""}`}
              onClick={() => setLang("hi")}
            >
              हिंदी
            </button>
          </div>
        </div>
      </header>

      <nav className="screen-tabs" aria-label="Primary screens">
        <button
          type="button"
          className={`tab-btn ${screen === "report" ? "is-active" : ""}`}
          onClick={() => setScreen("report")}
        >
          {t.tabReport}
        </button>
        <button
          type="button"
          className={`tab-btn ${screen === "map" ? "is-active" : ""}`}
          onClick={() => setScreen("map")}
        >
          {t.tabMap}
        </button>
        <button
          type="button"
          className={`tab-btn ${screen === "officer" ? "is-active" : ""}`}
          onClick={() => setScreen("officer")}
        >
          {t.tabOfficer}
        </button>
        <button
          type="button"
          className={`tab-btn ${screen === "review" ? "is-active" : ""}`}
          onClick={() => setScreen("review")}
        >
          {t.tabReview}
        </button>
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
          {screen === "map" ? (
            <PublicMap
              lang={lang}
              refreshSignal={mapRefreshTick}
              onTicketsLoaded={handleTicketsLoaded}
              onRunDemo={handleRunDemo}
            />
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
