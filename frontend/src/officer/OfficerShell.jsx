import React from "react";
import { LockIcon } from "../shared/icons";
import { formatTemplate, getText } from "../shared/i18n/index.js";

/**
 * Officer-only desktop-first shell (900px+ baseline, tablet-ready).
 * Routes: "/officer" (queue), "/officer/review", "/officer/resolved".
 * Contains ZERO citizen report forms.
 */
export default function OfficerShell({ route, navigate, lang, onLangChange }) {
  const t = getText(lang);
  const navItems = [
    { path: "/officer", label: formatTemplate(t.officer.navQueue, { n: 0 }) },
    { path: "/officer/review", label: formatTemplate(t.officer.navReview, { n: 0 }) },
    { path: "/officer/resolved", label: t.officer.navResolved },
  ];

  return (
    <div className="officer-shell">
      <aside className="officer-rail" aria-label="Officer navigation">
        <div className="officer-rail-head">
          <div>
            <h1 className="officer-rail-title">{t.officer.wardTitle}</h1>
            <p className="officer-rail-sub">{t.officer.wardSubtitle}</p>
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
        <section className="card">
          <div className="row-wrap">
            <LockIcon size={18} />
            <strong>{t.officer.pinTitle}</strong>
          </div>
          <p className="muted" style={{ margin: "8px 0 0" }}>
            Officer route <code>{route}</code> ready — PIN gate, queue, review &amp; resolved views (O1–O7) will be built in Steps 4–6.
          </p>
        </section>
      </main>
    </div>
  );
}
