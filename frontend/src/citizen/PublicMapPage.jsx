import React from "react";
import { getText } from "../shared/i18n/index.js";

export default function PublicMapPage({ lang = "en" }) {
  const t = getText(lang);
  return (
    <section className="card">
      <h2 style={{ margin: "0 0 8px", fontSize: "1.15rem" }}>{t.citizen.mapHeading}</h2>
      <p className="muted" style={{ margin: 0 }}>
        Route <code>/map</code> ready — Leaflet map &amp; read-only drawer (C5–C6) will be built in Step 3.
      </p>
    </section>
  );
}
