import React, { useCallback, useEffect, useState } from "react";
import { ApiError, fetchReviewQueue, fetchTickets, runDemoScenario } from "../shared/api";
import { RefreshIcon } from "../shared/icons";
import { formatTemplate, getText } from "../shared/i18n/index.js";
import { useVisibilityPolling } from "../shared/useVisibilityPolling";
import { computeDemoCounts, sortPriorityQueue } from "./officerUtils";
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
export default function OfficerShell({ route, navigate, lang, onLangChange }) {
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

  return (
    <div className="officer-shell">
      <aside className="officer-rail" aria-label="Officer navigation">
        <div className="officer-rail-head">
          <div>
            <h1 className="officer-rail-title">{to.wardTitle}</h1>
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
      </aside>

      <main className="officer-content">
        <section className="card officer-demo-bar" aria-label={to.runDemo}>
          <span className="chip chip-teal" style={{ fontSize: "0.86rem", padding: "6px 12px" }}>
            {formatTemplate(to.demoCounter, { x: demoCounts.reports, y: demoCounts.tickets })}
          </span>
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
