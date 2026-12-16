import React, { useState } from "react";
import { getOfficerPin } from "../shared/api";
import { LockIcon } from "../shared/icons";
import { getText } from "../shared/i18n/index.js";
import { verifyOfficerPin } from "./officerUtils";

/**
 * O1: Demo-level PIN gate reading VITE_OFFICER_PIN (never hardcoded).
 */
export default function PinGate({ lang = "en", onLangChange, onUnlock }) {
  const t = getText(lang);
  const to = t.officer;
  const configuredPin = getOfficerPin();

  const [pin, setPin] = useState("");
  const [error, setError] = useState("");

  const handleSubmit = (ev) => {
    ev.preventDefault();
    setError("");
    if (!configuredPin) {
      setError(to.pinMissingConfig);
      return;
    }
    if (!verifyOfficerPin(pin, configuredPin)) {
      setError(to.pinInvalid);
      return;
    }
    onUnlock();
  };

  return (
    <div className="pin-gate-wrap">
      <form className="card pin-gate-card" onSubmit={handleSubmit} noValidate>
        <div className="row-between">
          <div className="row-wrap">
            <LockIcon size={20} />
            <h1 style={{ margin: 0, fontSize: "1.18rem", fontWeight: 800 }}>{to.pinTitle}</h1>
          </div>
          <div className="lang-toggle" role="group" aria-label="Language toggle">
            <button
              type="button"
              className={`lang-toggle-btn ${lang === "en" ? "is-active" : ""}`}
              onClick={() => onLangChange("en")}
            >
              {t.common.en}
            </button>
            <button
              type="button"
              className={`lang-toggle-btn ${lang === "hi" ? "is-active" : ""}`}
              onClick={() => onLangChange("hi")}
            >
              {t.common.hi}
            </button>
          </div>
        </div>

        <p className="muted" style={{ margin: 0 }}>
          {to.pinPrompt}
        </p>

        {!configuredPin && (
          <p className="alert alert-warn" role="alert" style={{ margin: 0 }}>
            {to.pinMissingConfig}
          </p>
        )}

        <div className="form-group">
          <label htmlFor="officer-pin-input" className="field-label">
            {to.pinLabel}
          </label>
          <input
            id="officer-pin-input"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            className="pin-input"
            value={pin}
            onChange={(e) => {
              setPin(e.target.value);
              if (error) setError("");
            }}
            placeholder={to.pinPlaceholder}
            disabled={!configuredPin}
          />
        </div>

        {error && (
          <p className="alert alert-danger" role="alert" style={{ margin: 0 }}>
            {error}
          </p>
        )}

        <button type="submit" className="btn btn-teal btn-full" disabled={!configuredPin}>
          {to.pinUnlock}
        </button>
      </form>
    </div>
  );
}
