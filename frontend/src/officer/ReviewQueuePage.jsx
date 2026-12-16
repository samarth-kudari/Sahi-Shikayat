import React, { useState } from "react";
import { ApiError, resolveAssetUrl, submitReviewDecision } from "../shared/api";
import { DangerChip, FakeFlagChip, SeverityMeter, StatusChip } from "../shared/Chips";
import { RefreshIcon } from "../shared/icons";
import { formatTemplate, getText } from "../shared/i18n/index.js";
import {
  extractReviewFlags,
  extractReviewReasons,
  guessMergeCandidateId,
} from "./officerUtils";

/**
 * O6: Officer Review Tab from GET /review-queue.
 * Displays reason text, colour-coded fake-photo chips (red PHOTO_REUSED/GPS_MISMATCH,
 * amber NO_EXIF/OLD_PHOTO/EDITED_SOFTWARE), and Merge / Split / Reject buttons.
 */
export default function ReviewQueuePage({
  reviewQueue = [],
  allTickets = [],
  loading = false,
  error = "",
  lang = "en",
  onReload,
}) {
  const t = getText(lang);
  const to = t.officer;

  const [selectedTargets, setSelectedTargets] = useState({});
  const [busyId, setBusyId] = useState(null);
  const [actionError, setActionError] = useState("");

  const openTargets = (Array.isArray(allTickets) ? allTickets : []).filter(
    (tk) => tk && tk.status !== "resolved" && tk.status !== "rejected"
  );

  const handleDecision = async (ticket, uiAction) => {
    setActionError("");
    setBusyId(ticket.id);
    try {
      if (uiAction === "merge") {
        const chosenTarget =
          selectedTargets[ticket.id] ?? guessMergeCandidateId(ticket, openTargets);
        if (!chosenTarget) {
          setActionError(to.noMergeTarget);
          setBusyId(null);
          return;
        }
        await submitReviewDecision(ticket.id, {
          action: "merge",
          targetTicketId: Number(chosenTarget),
        });
      } else if (uiAction === "split") {
        // Backend POST /review/{id} uses action="approve" to keep as a separate open ticket.
        await submitReviewDecision(ticket.id, {
          action: "approve",
          note: "Split as separate open ticket by officer.",
        });
      } else {
        await submitReviewDecision(ticket.id, { action: "reject" });
      }
      if (onReload) await onReload();
    } catch (err) {
      if (err instanceof ApiError && (err.code === "RATE_LIMIT" || err.code === "TIMEOUT")) {
        setActionError(t.errors.rateLimitOrTimeout);
      } else if (err instanceof ApiError && err.code === "OFFLINE") {
        setActionError(t.errors.offline);
      } else {
        setActionError(err?.message || t.errors.offline);
      }
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="card">
      <div className="row-between row-wrap" style={{ marginBottom: "12px" }}>
        <h2 style={{ margin: 0, fontSize: "1.15rem", fontWeight: 800 }}>
          {formatTemplate(to.navReview, { n: reviewQueue.length })}
        </h2>
        <button type="button" className="btn btn-outline" onClick={onReload} disabled={loading}>
          <RefreshIcon size={16} />
          <span>{t.common.refresh}</span>
        </button>
      </div>

      {(error || actionError) && (
        <div className="alert alert-danger" role="alert" style={{ marginBottom: "12px" }}>
          {actionError || error}
        </div>
      )}

      {loading && reviewQueue.length === 0 ? (
        <div className="officer-skeleton-stack">
          <div className="skeleton-block" />
          <div className="skeleton-block" />
        </div>
      ) : reviewQueue.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>
          {to.emptyReview}
        </p>
      ) : (
        <div className="review-card-list">
          {reviewQueue.map((tk) => {
            const reasons = extractReviewReasons(tk);
            const flags = extractReviewFlags(tk);
            const candidateChoices = openTargets.filter((opt) => opt.id !== tk.id);
            const activeTarget =
              selectedTargets[tk.id] ?? guessMergeCandidateId(tk, candidateChoices) ?? "";
            const photoUrl = resolveAssetUrl(tk.primary_photo_url);

            return (
              <article key={tk.id} className="review-item-card">
                <div className="row-between row-wrap">
                  <div className="row-wrap">
                    <strong>
                      #{tk.id} {t.categories[tk.category] || tk.category || t.common.notAvailable}
                    </strong>
                    <DangerChip danger={Boolean(tk.danger)} lang={lang} />
                    <StatusChip status={tk.status} lang={lang} />
                  </div>
                  <SeverityMeter severity={tk.severity} danger={Boolean(tk.danger)} lang={lang} />
                </div>

                {photoUrl && (
                  <img
                    src={photoUrl}
                    alt={t.citizen.beforeAlt}
                    className="review-thumb"
                    loading="lazy"
                  />
                )}

                <div>
                  <h3 className="result-section-heading" style={{ marginBottom: "6px" }}>
                    {t.citizen.drawerReasons}
                  </h3>
                  {reasons.length === 0 ? (
                    <p className="muted" style={{ margin: 0 }}>{t.common.notAvailable}</p>
                  ) : (
                    <ul className="why-list">
                      {reasons.map((r, i) => (
                        <li key={i}>{r}</li>
                      ))}
                    </ul>
                  )}
                </div>

                {flags.length > 0 && (
                  <div className="flag-soft-list">
                    {flags.map((fl, i) => (
                      <FakeFlagChip
                        key={`${fl.code}-${i}`}
                        code={fl.code}
                        reason={fl.reason}
                        softCitizenMode={false}
                        lang={lang}
                      />
                    ))}
                  </div>
                )}

                <div className="review-actions-bar">
                  <label className="review-target-label">
                    <span className="muted" style={{ fontSize: "0.8rem" }}>
                      {to.mergeTargetPrompt}
                    </span>
                    <select
                      className="pin-input"
                      value={activeTarget}
                      onChange={(e) =>
                        setSelectedTargets((prev) => ({
                          ...prev,
                          [tk.id]: Number(e.target.value),
                        }))
                      }
                      disabled={busyId === tk.id || candidateChoices.length === 0}
                    >
                      {candidateChoices.length === 0 ? (
                        <option value="">{t.common.notAvailable}</option>
                      ) : (
                        candidateChoices.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            #{opt.id} {t.categories[opt.category] || opt.category} (
                            {opt.report_count ?? 1})
                          </option>
                        ))
                      )}
                    </select>
                  </label>

                  <div className="row-wrap">
                    <button
                      type="button"
                      className="btn btn-teal"
                      disabled={busyId === tk.id || !activeTarget}
                      onClick={() => handleDecision(tk, "merge")}
                    >
                      {to.btnMerge}
                    </button>
                    <button
                      type="button"
                      className="btn btn-outline"
                      disabled={busyId === tk.id}
                      onClick={() => handleDecision(tk, "split")}
                    >
                      {to.btnSplit}
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger"
                      disabled={busyId === tk.id}
                      onClick={() => handleDecision(tk, "reject")}
                    >
                      {to.btnReject}
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
