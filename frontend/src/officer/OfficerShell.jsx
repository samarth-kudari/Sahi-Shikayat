import React, { useCallback, useEffect, useState } from "react";
import { ApiError, fetchReviewQueue, fetchTickets, runDemoScenario } from "../shared/api";
import { RefreshIcon } from "../shared/icons";
import { formatTemplate, getText } from "../shared/i18n/index.js";
import { useVisibilityPolling } from "../shared/useVisibilityPolling";
import { computeDemoCounts, computeOfficerKpis, sortPriorityQueue } from "./officerUtils";
import PinGate from "./PinGate";
import PriorityQueuePage from "./PriorityQueuePage";
import ResolveModal from "./ResolveModal";
import ResolvedPage from "./ResolvedPage";
import ReviewQueuePage from "./ReviewQueuePage";

const SESSION_UNLOCK_KEY = "sahi_officer_unlocked";

/**
 * Officer-only desktop-first shell (900px+ baseline, tablet-ready).
 * Routes: "/officer" (queue), "/officer/review", "/officer/resolved".
 * Contains ZERO citizen report forms.
 */
export default function OfficerShell({ route, navigate, lang, onLangChange, session, onLogout }) {
  const t = getText(lang);
  const to = t.officer;

  const [unlocked, setUnlocked] = useState(() => {
    try {
      return typeof sessionStorage !== "undefined" && sessionStorage.getItem(SESSION_UNLOCK_KEY) === "1";
    } catch {
      return false;
    }
  });

  const [tickets, setTickets] = useState([]);
  const [reviewQueue, setReviewQueue] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [resolvingTicket, setResolvingTicket] = useState(null);
  const [demoRunning, setDemoRunning] = useState(false);
  const [demoError, setDemoError] = useState("");
  const [seedSummary, setSeedSummary] = useState(null);
  const [lastSyncedAt, setLastSyncedAt] = useState("");

  const loadOfficerData = useCallback(
    async ({ initial = false } = {}) => {
      if (!unlocked) return;
      if (initial) setLoading(true);
      setError("");
      try {
        const [allTickets, reviewRows] = await Promise.all([
          fetchTickets(),
          fetchReviewQueue(),
        ]);
        setTickets(allTickets);
        setReviewQueue(reviewRows);
        setLastSyncedAt(
          new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })
        );
      } catch (err) {
        if (err instanceof ApiError && (err.code === "RATE_LIMIT" || err.code === "TIMEOUT")) {
          setError(t.errors.rateLimitOrTimeout);
        } else if (err instanceof ApiError && err.code === "OFFLINE") {
          setError(t.errors.offline);
        } else {
          setError(err?.message || t.errors.offline);
        }
      } finally {
        if (initial) setLoading(false);
      }
    },
    [unlocked, t.errors.offline, t.errors.rateLimitOrTimeout]
  );

  useEffect(() => {
    if (unlocked) {
      loadOfficerData({ initial: true });
    }
  }, [unlocked, loadOfficerData]);

  useVisibilityPolling(() => loadOfficerData({ initial: false }), 15000, unlocked);

  if (!unlocked) {
    return (
      <PinGate
        lang={lang}
        onLangChange={onLangChange}
        onUnlock={() => {
          try {
            sessionStorage.setItem(SESSION_UNLOCK_KEY, "1");
          } catch {
            // Ignore storage restrictions.
          }
          setUnlocked(true);
        }}
      />
    );
  }

  const handleRunDemo = async () => {
    setDemoRunning(true);
    setDemoError("");
    try {
      const res = await runDemoScenario();
      setSeedSummary(res);
      await loadOfficerData({ initial: false });
    } catch (err) {
      if (err instanceof ApiError && (err.code === "RATE_LIMIT" || err.code === "TIMEOUT")) {
        setDemoError(t.errors.rateLimitOrTimeout);
      } else if (err instanceof ApiError && err.code === "OFFLINE") {
        setDemoError(t.errors.offline);
      } else {
        setDemoError(err?.message || t.errors.offline);
      }
    } finally {
      setDemoRunning(false);
    }
  };

  const activeQueueCount = sortPriorityQueue(tickets).length;
  const demoCounts = computeDemoCounts(seedSummary, tickets);
  const navItems = [
    { path: "/officer", label: formatTemplate(to.navQueue, { n: activeQueueCount }) },
    { path: "/officer/review", label: formatTemplate(to.navReview, { n: reviewQueue.length }) },
    { path: "/officer/resolved", label: to.navResolved },
  ];

  const kpis = computeOfficerKpis(tickets, reviewQueue);

  return (
    <div className="officer-shell">
      <aside className="officer-rail" aria-label="Officer navigation">
        <div className="officer-rail-head">
          <div>
            <h1 className="officer-rail-title">{session?.name || to.wardTitle}</h1>
            <p className="officer-rail-sub">{to.wardSubtitle}</p>
          </div>
          <div className="lang-toggle" role="group" aria-label="Language toggle">
            <button
              type="button"
              className={`lang-toggle-btn ${lang === "en" ? "is-active" : ""}`}
              onClick={() => onLangChange("en")}
            >
              {t.common.en}
            </button>
            <button
              type="button"
              className={`lang-toggle-btn ${lang === "hi" ? "is-active" : ""}`}
              onClick={() => onLangChange("hi")}
            >
              {t.common.hi}
            </button>
          </div>
        </div>

        <nav className="officer-rail-nav">
          {navItems.map((item) => (
            <button
              key={item.path}
              type="button"
              className={`officer-rail-btn ${route === item.path ? "is-active" : ""}`}
              onClick={() => navigate(item.path)}
              aria-current={route === item.path ? "page" : undefined}
            >
              <span>{item.label}</span>
            </button>
          ))}
        </nav>

        {onLogout && (
          <div className="officer-rail-foot">
            <button type="button" className="officer-rail-logout" onClick={onLogout}>
              {t.auth.signOut}
            </button>
          </div>
        )}
      </aside>

      <main className="officer-content">
        <section className="officer-kpi-grid" aria-label={to.wardSubtitle}>
          <button
            type="button"
            className="card kpi-card"
            onClick={() => navigate("/officer")}
          >
            <span className="kpi-label">{to.kpiActive}</span>
            <strong className="kpi-value mono">{kpis.activeCount}</strong>
          </button>
          <button
            type="button"
            className={`card kpi-card ${kpis.dangerCount > 0 ? "is-danger" : ""}`}
            onClick={() => navigate("/officer")}
          >
            <span className="kpi-label">{to.kpiDanger}</span>
            <strong className="kpi-value mono">{kpis.dangerCount}</strong>
          </button>
          <button
            type="button"
            className={`card kpi-card ${kpis.breachedCount > 0 ? "is-danger" : ""}`}
            onClick={() => navigate("/officer")}
          >
            <span className="kpi-label">{to.kpiBreached}</span>
            <strong className="kpi-value mono">{kpis.breachedCount}</strong>
          </button>
          <button
            type="button"
            className={`card kpi-card ${kpis.reviewCount > 0 ? "is-amber" : ""}`}
            onClick={() => navigate("/officer/review")}
          >
            <span className="kpi-label">{to.kpiReview}</span>
            <strong className="kpi-value mono">{kpis.reviewCount}</strong>
          </button>
          <button
            type="button"
            className="card kpi-card is-teal"
            onClick={() => navigate("/officer/resolved")}
          >
            <span className="kpi-label">{to.kpiResolved}</span>
            <strong className="kpi-value mono">{kpis.resolvedCount}</strong>
          </button>
        </section>

        <section className="card officer-demo-bar" aria-label={to.runDemo}>
          <div className="row-wrap">
            <span className="chip chip-teal" style={{ fontSize: "0.86rem", padding: "6px 12px" }}>
              {formatTemplate(to.demoCounter, { x: demoCounts.reports, y: demoCounts.tickets })}
            </span>
            {lastSyncedAt && (
              <span className="muted mono" style={{ fontSize: "0.78rem" }}>
                {to.lastSynced}: {lastSyncedAt}
              </span>
            )}
          </div>
          <button
            type="button"
            className="btn btn-teal"
            onClick={handleRunDemo}
            disabled={demoRunning}
          >
            <RefreshIcon size={16} />
            <span>{demoRunning ? to.runningDemo : to.runDemo}</span>
          </button>
        </section>

        {error && tickets.length > 0 && (
          <div className="alert alert-warn row-between" role="status">
            <span>{t.common.offlineBanner}</span>
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => loadOfficerData({ initial: false })}
            >
              {t.common.staleRetry}
            </button>
          </div>
        )}

        {demoError && (
          <p className="alert alert-danger" role="alert" style={{ margin: 0 }}>
            {demoError}
          </p>
        )}

        {route === "/officer/review" ? (
          <ReviewQueuePage
            reviewQueue={reviewQueue}
            allTickets={tickets}
            loading={loading}
            error={error}
            lang={lang}
            onReload={() => loadOfficerData({ initial: false })}
          />
        ) : route === "/officer/resolved" ? (
          <ResolvedPage tickets={tickets} loading={loading} lang={lang} />
        ) : (
          <PriorityQueuePage
            tickets={tickets}
            loading={loading}
            error={error}
            lang={lang}
            onReload={() => loadOfficerData({ initial: false })}
            onResolveRequest={(tk) => setResolvingTicket(tk)}
          />
        )}

        {resolvingTicket && (
          <ResolveModal
            ticket={resolvingTicket}
            lang={lang}
            onClose={() => setResolvingTicket(null)}
            onResolved={() => loadOfficerData({ initial: false })}
          />
        )}
      </main>
    </div>
  );
}
