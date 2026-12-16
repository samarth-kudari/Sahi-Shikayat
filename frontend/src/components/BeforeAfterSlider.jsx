import React, { useState } from "react";
import { getText } from "../i18n";

/**
 * Interactive Before / After photo comparison slider.
 */
export default function BeforeAfterSlider({ lang = "en", beforeUrl, afterUrl }) {
  const [position, setPosition] = useState(50);
  const t = getText(lang);

  if (!beforeUrl && !afterUrl) {
    return <p className="muted">{t.officer.noPhotos}</p>;
  }

  if (!afterUrl) {
    return (
      <div className="before-only-card">
        <span className="slider-tag slider-tag-before">{t.map.before}</span>
        <img
          src={beforeUrl}
          alt={t.map.before}
          className="slider-single-img"
          loading="lazy"
          decoding="async"
        />
      </div>
    );
  }

  if (!beforeUrl) {
    return (
      <div className="before-only-card">
        <span className="slider-tag slider-tag-after">{t.map.after}</span>
        <img
          src={afterUrl}
          alt={t.map.after}
          className="slider-single-img"
          loading="lazy"
          decoding="async"
        />
      </div>
    );
  }

  return (
    <div className="ba-slider">
      <div className="ba-viewport">
        <img
          src={afterUrl}
          alt={t.map.after}
          className="ba-img ba-img-after"
          loading="lazy"
          decoding="async"
        />
        <img
          src={beforeUrl}
          alt={t.map.before}
          className="ba-img ba-img-before"
          style={{ clipPath: `inset(0 ${100 - position}% 0 0)` }}
          loading="lazy"
          decoding="async"
        />
        <div className="ba-divider" style={{ left: `${position}%` }} aria-hidden="true">
          <span className="ba-knob">&#x2194;</span>
        </div>
        <span className="slider-tag slider-tag-before">{t.map.before}</span>
        <span className="slider-tag slider-tag-after">{t.map.after}</span>
      </div>
      <label className="ba-range-label">
        <span className="sr-only">{t.map.beforeAfterTitle}</span>
        <input
          type="range"
          min="0"
          max="100"
          value={position}
          onChange={(e) => setPosition(Number(e.target.value))}
          className="ba-range"
        />
      </label>
    </div>
  );
}
