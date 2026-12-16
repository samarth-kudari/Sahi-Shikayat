import React from "react";
import { getText } from "../shared/i18n/index.js";

export default function ReportPage({ lang = "en" }) {
  const t = getText(lang);
  return (
    <section className="card">
      <h2 style={{ margin: "0 0 8px", fontSize: "1.15rem" }}>{t.citizen.reportHeading}</h2>
      <p className="muted" style={{ margin: 0 }}>
        Route <code>/</code> ready — Citizen capture &amp; result flow (C1–C4, C8) will be built in Step 2.
      </p>
    </section>
  );
}
