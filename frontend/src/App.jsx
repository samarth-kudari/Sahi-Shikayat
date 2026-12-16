import React, { useState } from "react";
import PublicMap from "./components/PublicMap";
import ReportForm from "./components/ReportForm";
import ResultCard from "./components/ResultCard";

export default function App() {
  const [screen, setScreen] = useState("report"); // "report" | "map"
  const [reportResult, setReportResult] = useState(null);

  return (
    <div className={`app-shell ${screen === "map" ? "app-shell-wide" : ""}`}>
      <header className="app-header">
        <div className="brand">
          <span className="brand-dot" aria-hidden="true" />
          <div>
            <h1>Sahi Shikayat</h1>
            <p className="subtitle">Civic Issue Triage</p>
          </div>
        </div>
        <nav className="screen-tabs" aria-label="Primary screens">
          <button
            type="button"
            className={`tab-btn ${screen === "report" ? "is-active" : ""}`}
            onClick={() => setScreen("report")}
          >
            Report
          </button>
          <button
            type="button"
            className={`tab-btn ${screen === "map" ? "is-active" : ""}`}
            onClick={() => setScreen("map")}
          >
            Public Map
          </button>
        </nav>
      </header>

      <main className="app-main">
        {screen === "map" ? (
          <PublicMap />
        ) : reportResult ? (
          <ResultCard
            result={reportResult}
            onReportAnother={() => setReportResult(null)}
          />
        ) : (
          <ReportForm onSuccess={setReportResult} />
        )}
      </main>
    </div>
  );
}
