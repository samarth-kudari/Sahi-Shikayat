import React, { useState } from "react";
import { getText } from "../shared/i18n/index.js";

/**
 * O5: Interactive Before / After photo comparator using CSS clip-path and a range slider.
 */
export default function BeforeAfterSlider({ beforeUrl, afterUrl, lang = "en" }) {
  const t = getText(lang);
  const [splitPct, setSplitPct] = useState(50);

  if (!beforeUrl && !afterUrl) {
    return (
      <div className="tile-placeholder muted">{t.common.notAvailable}</div>
    );
  }

  return (
    <div className="ba-slider-card">
      <div className="ba-viewport">
        {afterUrl ? (
          <img src={afterUrl} alt={t.citizen.afterAlt} className="ba-img" loading="lazy" />
        ) : (
          <div className="ba-missing muted">{t.citizen.drawerAfterPending}</div>
        )}

        {beforeUrl && (
          <div
            className="ba-before-layer"
            style={{ clipPath: `inset(0 ${100 - splitPct}% 0 0)` }}
          >
            <img src={beforeUrl} alt={t.citizen.beforeAlt} className="ba-img" loading="lazy" />
          </div>
        )}

        <span className="ba-tag ba-tag-left">{t.citizen.drawerBefore}</span>
        <span className="ba-tag ba-tag-right">{t.citizen.drawerAfter}</span>
        <span className="ba-divider" style={{ left: `${splitPct}%` }} aria-hidden="true" />
      </div>

      <label className="ba-range-label">
        <span className="sr-only">Before and after slider</span>
        <input
          type="range"
          min="0"
          max="100"
          value={splitPct}
          onChange={(e) => setSplitPct(Number(e.target.value))}
          className="ba-range-input"
        />
      </label>
    </div>
  );
}
