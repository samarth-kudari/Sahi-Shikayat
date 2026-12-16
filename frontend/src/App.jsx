import React, { Suspense, lazy, useCallback, useEffect, useState } from "react";
import CitizenShell from "./citizen/CitizenShell";
import LoginPage from "./shared/LoginPage";
import {
  clearAuthSession,
  getStoredAuthSession,
  saveCitizenSession,
  saveOfficerSession,
} from "./shared/authSession.js";
import { getText } from "./shared/i18n/index.js";
import { isLoginRoute, isOfficerRoute, normalizeRoute } from "./shared/routing";

const OfficerShell = lazy(() => import("./officer/OfficerShell"));

export default function App() {
  const [route, setRoute] = useState(() => normalizeRoute(window.location.pathname));
  const [authSession, setAuthSession] = useState(() => getStoredAuthSession());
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
    const onPopState = () => {
      setRoute(normalizeRoute(window.location.pathname));
      setAuthSession(getStoredAuthSession());
    };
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

  const handleCitizenLogin = useCallback(
    ({ name, phone }) => {
      const nextSession = saveCitizenSession({ name, phone });
      setAuthSession(nextSession);
      navigate("/");
    },
    [navigate]
  );

  const handleOfficerLogin = useCallback(
    ({ adminId }) => {
      const nextSession = saveOfficerSession({ adminId });
      setAuthSession(nextSession);
      navigate("/officer");
    },
    [navigate]
  );

  const handleLogout = useCallback(() => {
    clearAuthSession();
    setAuthSession(null);
    navigate("/login");
  }, [navigate]);

  const t = getText(lang);

  if (isLoginRoute(route) || !authSession) {
    return (
      <LoginPage
        initialRole={isOfficerRoute(route) ? "officer" : "citizen"}
        lang={lang}
        onLangChange={setLang}
        onCitizenLogin={handleCitizenLogin}
        onOfficerLogin={handleOfficerLogin}
      />
    );
  }

  if (isOfficerRoute(route)) {
    if (authSession.role !== "officer") {
      return (
        <LoginPage
          initialRole="officer"
          lang={lang}
          onLangChange={setLang}
          onCitizenLogin={handleCitizenLogin}
          onOfficerLogin={handleOfficerLogin}
        />
      );
    }

    return (
      <Suspense
        fallback={
          <div className="pin-gate-wrap">
            <div className="card muted">{t.common.loading}</div>
          </div>
        }
      >
        <OfficerShell
          route={route}
          navigate={navigate}
          lang={lang}
          onLangChange={setLang}
          session={authSession}
          onLogout={handleLogout}
        />
      </Suspense>
    );
  }

  return (
    <CitizenShell
      route={route}
      navigate={navigate}
      lang={lang}
      onLangChange={setLang}
      session={authSession}
      onLogout={handleLogout}
    />
  );
}
