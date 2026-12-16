import React, { useState } from "react";

/**
 * Interactive Before / After photo comparison slider.
 * Renders After as the base layer and clips Before on top via CSS clip-path.
 */
export default function BeforeAfterSlider({ beforeUrl, afterUrl }) {
  const [position, setPosition] = useState(50);

  if (!beforeUrl && !afterUrl) {
    return <p className="muted">No photos attached yet.</p>;
  }

  if (!afterUrl) {
    return (
      <div className="before-only-card">
        <span className="slider-tag slider-tag-before">Before</span>
        <img src={beforeUrl} alt="Reported issue before repair" className="slider-single-img" />
      </div>
    );
  }

  if (!beforeUrl) {
    return (
      <div className="before-only-card">
        <span className="slider-tag slider-tag-after">After</span>
        <img src={afterUrl} alt="Resolved issue after repair" className="slider-single-img" />
      </div>
    );
  }

  return (
    <div className="ba-slider">
      <div className="ba-viewport">
        <img src={afterUrl} alt="After repair" className="ba-img ba-img-after" />
        <img
          src={beforeUrl}
          alt="Before repair"
          className="ba-img ba-img-before"
          style={{ clipPath: `inset(0 ${100 - position}% 0 0)` }}
        />
        <div className="ba-divider" style={{ left: `${position}%` }} aria-hidden="true">
          <span className="ba-knob">&#x2194;</span>
        </div>
        <span className="slider-tag slider-tag-before">Before</span>
        <span className="slider-tag slider-tag-after">After</span>
      </div>
      <label className="ba-range-label">
        <span className="sr-only">Before and after comparison slider</span>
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
