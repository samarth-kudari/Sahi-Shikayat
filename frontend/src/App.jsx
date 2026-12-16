import React, { Suspense, lazy, useCallback, useEffect, useState } from "react";
import CitizenShell from "./citizen/CitizenShell";
import { getText } from "./shared/i18n/index.js";
import { isOfficerRoute, normalizeRoute } from "./shared/routing";

const OfficerShell = lazy(() => import("./officer/OfficerShell"));

export default function App() {
  const [route, setRoute] = useState(() => normalizeRoute(window.location.pathname));
  const [lang, setLang] = useState(() => {
    try {
      const saved = typeof localStorage !== "undefined" ? localStorage.getItem("sahi_lang") : null;
      return saved === "hi" ? "hi" : "en";
    } catch {
      return "en";
    }
  });

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.lang = lang;
    }
    try {
      if (typeof localStorage !== "undefined") localStorage.setItem("sahi_lang", lang);
    } catch {
      // Ignore storage restrictions.
    }
  }, [lang]);

  useEffect(() => {
    const onPopState = () => setRoute(normalizeRoute(window.location.pathname));
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const navigate = useCallback((targetPath) => {
    const next = normalizeRoute(targetPath);
    if (window.location.pathname !== next) {
      window.history.pushState({}, "", next);
    }
    setRoute(next);
  }, []);

  const t = getText(lang);

  if (isOfficerRoute(route)) {
    return (
      <Suspense
        fallback={
          <div className="pin-gate-wrap">
            <div className="card muted">{t.common.loading}</div>
          </div>
        }
      >
        <OfficerShell route={route} navigate={navigate} lang={lang} onLangChange={setLang} />
      </Suspense>
    );
  }

  return <CitizenShell route={route} navigate={navigate} lang={lang} onLangChange={setLang} />;
}
