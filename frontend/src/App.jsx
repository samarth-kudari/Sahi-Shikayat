import React, { useState } from "react";
import ReportForm from "./components/ReportForm";
import ResultCard from "./components/ResultCard";

export default function App() {
  const [reportResult, setReportResult] = useState(null);

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="brand">
          <span className="brand-dot" aria-hidden="true" />
          <div>
            <h1>Sahi Shikayat</h1>
            <p className="subtitle">Civic Issue Triage</p>
          </div>
        </div>
        <span className="pill-screen">Report Issue</span>
      </header>

      <main className="app-main">
        {reportResult ? (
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
