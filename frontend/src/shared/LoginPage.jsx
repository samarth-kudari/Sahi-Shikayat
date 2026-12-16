import React, { useEffect, useState } from "react";
import { getOfficerPin } from "./api";
import { verifyOfficerPin } from "./authSession.js";
import { getText } from "./i18n/index.js";
import { LockIcon, ShieldIcon } from "./icons";

/**
 * Unified Login Page for both User (Citizen) and Admin (Ward Officer).
 * Keeps Citizen and Officer experiences in one cohesive portal while strictly
 * protecting Officer controls behind VITE_OFFICER_PIN.
 */
export default function LoginPage({
  initialRole = "citizen",
  lang = "en",
  onLangChange,
  onCitizenLogin,
  onOfficerLogin,
}) {
  const t = getText(lang);
  const ta = t.auth;
  const to = t.officer;
  const configuredPin = getOfficerPin();

  const [roleTab, setRoleTab] = useState(initialRole === "officer" ? "officer" : "citizen");
  const [userName, setUserName] = useState("");
  const [userPhone, setUserPhone] = useState("");
  const [adminId, setAdminId] = useState("Ward 14 Officer");
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    setRoleTab(initialRole === "officer" ? "officer" : "citizen");
    setError("");
  }, [initialRole]);

  const handleRoleSwitch = (nextRole) => {
    setRoleTab(nextRole);
    setError("");
  };

  const handleUserSubmit = (ev) => {
    ev.preventDefault();
    setError("");
    if (!userName.trim()) {
      setError(ta.userNameRequired);
      return;
    }
    onCitizenLogin({ name: userName.trim(), phone: userPhone.trim() });
  };

  const handleAdminSubmit = (ev) => {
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
    onOfficerLogin({ adminId: adminId.trim() || "Ward 14 Officer" });
  };

  return (
    <div className="login-portal-wrap">
      <div className="login-portal-shell">
        <section className="login-visual-panel">
          <img
            src="/images/hero-civic-street.jpg"
            alt={t.citizen.heroPhotoAlt}
            width={960}
            height={540}
            fetchPriority="high"
            decoding="async"
            className="login-visual-img"
          />
          <div className="login-visual-overlay">
            <span className="chip chip-teal login-badge">{ta.portalBadge}</span>
            <h1 className="login-visual-title">{t.appName}</h1>
            <p className="login-visual-sub">{t.citizen.heroSub}</p>
          </div>
        </section>

        <section className="card login-form-panel">
          <div className="row-between">
            <div className="brand-mark">
              <span className="brand-icon-box">
                <ShieldIcon size={20} />
              </span>
              <div>
                <h2 className="brand-title">{ta.loginTitle}</h2>
                <p className="brand-sub">{t.appTagline}</p>
              </div>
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

          <p className="muted" style={{ margin: 0, fontSize: "0.88rem" }}>
            {ta.loginSubtitle}
          </p>

          <div className="login-role-tabs" role="tablist" aria-label={ta.loginTitle}>
            <button
              type="button"
              role="tab"
              aria-selected={roleTab === "citizen"}
              className={`login-role-tab ${roleTab === "citizen" ? "is-active" : ""}`}
              onClick={() => handleRoleSwitch("citizen")}
            >
              <ShieldIcon size={16} />
              <span>{ta.roleUser}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={roleTab === "officer"}
              className={`login-role-tab ${roleTab === "officer" ? "is-active" : ""}`}
              onClick={() => handleRoleSwitch("officer")}
            >
              <LockIcon size={16} />
              <span>{ta.roleAdmin}</span>
            </button>
          </div>

          {roleTab === "citizen" ? (
            <form className="login-form" onSubmit={handleUserSubmit} noValidate>
              <div className="form-group">
                <label htmlFor="login-user-name" className="field-label">
                  {ta.userNameLabel} <span aria-hidden="true">*</span>
                </label>
                <input
                  id="login-user-name"
                  type="text"
                  className="login-input"
                  value={userName}
                  onChange={(e) => {
                    setUserName(e.target.value);
                    if (error) setError("");
                  }}
                  placeholder={ta.userNamePlaceholder}
                  autoComplete="name"
                />
              </div>

              <div className="form-group">
                <label htmlFor="login-user-phone" className="field-label">
                  {ta.userPhoneLabel}
                </label>
                <input
                  id="login-user-phone"
                  type="tel"
                  inputMode="tel"
                  className="login-input"
                  value={userPhone}
                  onChange={(e) => setUserPhone(e.target.value)}
                  placeholder={ta.userPhonePlaceholder}
                  autoComplete="tel"
                />
              </div>

              {error && (
                <p className="alert alert-danger" role="alert" style={{ margin: 0 }}>
                  {error}
                </p>
              )}

              <button type="submit" className="btn btn-teal btn-full">
                {ta.userSubmit}
              </button>
            </form>
          ) : (
            <form className="login-form" onSubmit={handleAdminSubmit} noValidate>
              {!configuredPin && (
                <p className="alert alert-warn" role="alert" style={{ margin: 0 }}>
                  {to.pinMissingConfig}
                </p>
              )}

              <div className="form-group">
                <label htmlFor="login-admin-id" className="field-label">
                  {ta.adminIdLabel}
                </label>
                <input
                  id="login-admin-id"
                  type="text"
                  className="login-input"
                  value={adminId}
                  onChange={(e) => setAdminId(e.target.value)}
                  placeholder={ta.adminIdPlaceholder}
                  autoComplete="username"
                />
              </div>

              <div className="form-group">
                <label htmlFor="login-admin-pin" className="field-label">
                  {ta.adminPinLabel} <span aria-hidden="true">*</span>
                </label>
                <input
                  id="login-admin-pin"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  className="pin-input"
                  value={pin}
                  onChange={(e) => {
                    setPin(e.target.value);
                    if (error) setError("");
                  }}
                  placeholder={ta.adminPinPlaceholder}
                  disabled={!configuredPin}
                />
              </div>

              {error && (
                <p className="alert alert-danger" role="alert" style={{ margin: 0 }}>
                  {error}
                </p>
              )}

              <button type="submit" className="btn btn-teal btn-full" disabled={!configuredPin}>
                {ta.adminSubmit}
              </button>
            </form>
          )}

          <p className="muted" style={{ margin: 0, fontSize: "0.78rem" }}>
            {ta.demoNotice}
          </p>
        </section>
      </div>
    </div>
  );
}
