import React, { Suspense, lazy } from "react";
import { CameraIcon, MapIcon, ShieldIcon } from "../shared/icons";
import { formatTemplate, getText } from "../shared/i18n/index.js";
import ReportPage from "./ReportPage";

const PublicMapPage = lazy(() => import("./PublicMapPage"));

/**
 * Citizen-only mobile-first shell (390px baseline).
 * Routes: "/" (Report) and "/map" (Public Map).
 * Contains ZERO officer controls, status buttons, review actions, or seed triggers.
 */
export default function CitizenShell({ route, navigate, lang, onLangChange, session, onLogout }) {
  const t = getText(lang);
  const isMap = route === "/map";

  return (
    <div className="citizen-shell">
      <header className="citizen-topbar">
        <div className="citizen-topbar-inner">
          <div className="brand-mark">
            <span className="brand-icon-box">
              <ShieldIcon size={20} />
            </span>
            <div>
              <h1 className="brand-title">{t.appName}</h1>
              <p className="brand-sub">
                {session?.name
                  ? formatTemplate(t.auth.signedInAs, { name: session.name })
                  : t.appTagline}
              </p>
            </div>
          </div>

          <div className="topbar-actions">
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
            {onLogout && (
              <button type="button" className="btn-signout-sm" onClick={onLogout}>
                {t.auth.signOut}
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="citizen-main">
        {isMap ? (
          <Suspense fallback={<div className="skeleton-block" aria-label={t.common.loading} />}>
            <PublicMapPage lang={lang} onOpenReport={() => navigate("/")} />
          </Suspense>
        ) : (
          <ReportPage lang={lang} onOpenMap={() => navigate("/map")} />
        )}
      </main>

      <nav className="citizen-bottom-nav" aria-label="Citizen navigation">
        <button
          type="button"
          className={`citizen-nav-btn ${!isMap ? "is-active" : ""}`}
          onClick={() => navigate("/")}
          aria-current={!isMap ? "page" : undefined}
        >
          <CameraIcon size={18} />
          <span>{t.citizen.tabReport}</span>
        </button>
        <button
          type="button"
          className={`citizen-nav-btn ${isMap ? "is-active" : ""}`}
          onClick={() => navigate("/map")}
          aria-current={isMap ? "page" : undefined}
        >
          <MapIcon size={18} />
          <span>{t.citizen.tabMap}</span>
        </button>
      </nav>
    </div>
  );
}
