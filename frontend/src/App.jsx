import React, { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { computeDedupStats, extractSeedStats, fetchTickets, runDemoScenario } from "./api";
import {
  BarChartIcon,
  CameraIcon,
  FileTextIcon,
  HomeIcon,
  MapIcon,
  ShieldCityIcon,
} from "./components/Icons";
import LandingHome from "./components/LandingHome";
import ReportForm from "./components/ReportForm";
import ResultCard from "./components/ResultCard";
import { SUPPORTED_LANGUAGES, formatTemplate, getText } from "./i18n";

const TrackIssue = lazy(() => import("./components/TrackIssue"));
const PublicMap = lazy(() => import("./components/PublicMap"));
const OfficerDashboard = lazy(() => import("./components/OfficerDashboard"));
const ReviewQueue = lazy(() => import("./components/ReviewQueue"));

export default function App() {
  const [lang, setLang] = useState("en");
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
      // Handled per screen.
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
      const parsedStats = extractSeedStats(result);
      if (parsedStats) {
        setStats(parsedStats);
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
    { id: "home", label: t.tabHome, Icon: HomeIcon },
    { id: "report", label: t.tabReport, Icon: CameraIcon },
    { id: "map", label: t.tabMap, Icon: MapIcon },
    { id: "track", label: t.tabTrack, Icon: FileTextIcon },
    { id: "officer", label: t.tabOfficer, Icon: BarChartIcon },
    { id: "review", label: t.tabReview, Icon: ShieldCityIcon },
  ];

  return (
    <div
      className={`app-shell ${isWide ? "app-shell-wide" : ""} ${largeText ? "is-large-text" : ""}`}
    >
      {/* Midnight Navy Municipal Header matching Reference Images */}
      <header className="navy-topbar">
        <div className="navy-topbar-inner">
          <button type="button" className="brand brand-btn" onClick={() => setScreen("home")}>
            <span className="brand-badge-light">
              <ShieldCityIcon size={20} />
            </span>
            <div>
              <h1>{t.appTitle}</h1>
              <p className="subtitle-light">{t.appSubtitle}</p>
            </div>
          </button>

          <nav className="desktop-nav" aria-label="Primary navigation">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`desktop-nav-btn ${screen === item.id ? "is-active" : ""}`}
                onClick={() => setScreen(item.id)}
              >
                {item.label}
              </button>
            ))}
          </nav>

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
        </div>
      </header>

      <div className="page-container">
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
          <div key={screen} className="screen-stage">
            <Suspense fallback={<div className="card muted">{t.loadingScreen}</div>}>
              {screen === "home" ? (
                <LandingHome
                  lang={lang}
                  refreshSignal={mapRefreshTick}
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
                <TrackIssue lang={lang} refreshSignal={mapRefreshTick} />
              ) : screen === "officer" ? (
                <OfficerDashboard
                  lang={lang}
                  refreshSignal={mapRefreshTick}
                  onTicketsLoaded={handleTicketsLoaded}
                  onRunDemo={handleRunDemo}
                  onOpenEvidence={() => setScreen("review")}
                />
              ) : screen === "review" ? (
                <ReviewQueue lang={lang} refreshSignal={mapRefreshTick} />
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
          </div>
        </main>
      </div>

      {/* Fixed Mobile Bottom Navigation with primary Report action emphasis */}
      <nav className="mobile-bottom-nav" aria-label="Mobile navigation">
        {navItems.map(({ id, label, Icon }) => {
          const isPrimaryAction = id === "report";
          return (
            <button
              key={id}
              type="button"
              className={`bottom-nav-btn ${screen === id ? "is-active" : ""} ${isPrimaryAction ? "is-primary-tab" : ""}`}
              onClick={() => setScreen(id)}
              aria-current={screen === id ? "page" : undefined}
            >
              <span className="bottom-nav-icon">
                <Icon size={isPrimaryAction ? 20 : 18} />
              </span>
              <span>{label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
