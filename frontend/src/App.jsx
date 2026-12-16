import React, { useState } from "react";
import OfficerDashboard from "./components/OfficerDashboard";
import PublicMap from "./components/PublicMap";
import ReportForm from "./components/ReportForm";
import ResultCard from "./components/ResultCard";
import ReviewQueue from "./components/ReviewQueue";

export default function App() {
  const [screen, setScreen] = useState("report"); // "report" | "map" | "officer" | "review"
  const [reportResult, setReportResult] = useState(null);

  const isWide = screen !== "report";

  return (
    <div className={`app-shell ${isWide ? "app-shell-wide" : ""}`}>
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
            Map
          </button>
          <button
            type="button"
            className={`tab-btn ${screen === "officer" ? "is-active" : ""}`}
            onClick={() => setScreen("officer")}
          >
            Officer
          </button>
          <button
            type="button"
            className={`tab-btn ${screen === "review" ? "is-active" : ""}`}
            onClick={() => setScreen("review")}
          >
            Review
          </button>
        </nav>
      </header>

      <main className="app-main">
        {screen === "map" ? (
          <PublicMap />
        ) : screen === "officer" ? (
          <OfficerDashboard />
        ) : screen === "review" ? (
          <ReviewQueue />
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
