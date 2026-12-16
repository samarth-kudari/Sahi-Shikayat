import React, { useEffect, useRef, useState } from "react";
import { ApiError, patchTicket, resolveAssetUrl } from "../shared/api";
import { UploadIcon } from "../shared/icons";
import { formatTemplate, getText } from "../shared/i18n/index.js";
import { compressImageToWidth } from "../shared/imageCompress";
import BeforeAfterSlider from "./BeforeAfterSlider";
import { isProofNeedsReview } from "./officerUtils";

/**
 * O5: Resolve modal requiring an after_photo upload via PATCH /tickets/{id}.
 * Shows Before/After slider once resolved, or displays proof-of-fix needs_review reason if returned.
 */
export default function ResolveModal({ ticket, lang = "en", onClose, onResolved }) {
  const t = getText(lang);
  const to = t.officer;

  const [afterFile, setAfterFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [needsReviewReason, setNeedsReviewReason] = useState("");
  const [resolvedTicket, setResolvedTicket] = useState(null);

  const fileRef = useRef(null);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const handleFileChange = async (ev) => {
    const raw = ev.target.files?.[0];
    ev.target.value = "";
    if (!raw) return;
    setError("");
    const compressed = await compressImageToWidth(raw, 1280);
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setAfterFile(compressed);
    setPreviewUrl(URL.createObjectURL(compressed));
  };

  const handleSubmit = async (ev) => {
    ev.preventDefault();
    setError("");
    setNeedsReviewReason("");

    if (!afterFile) {
      setError(t.errors.missingPhoto);
      fileRef.current?.focus();
      return;
    }

    setSubmitting(true);
    try {
      const updated = await patchTicket(ticket.id, {
        status: "resolved",
        resolutionNote: note.trim(),
        afterPhotoFile: afterFile,
      });

      if (isProofNeedsReview(updated)) {
        setNeedsReviewReason(
          updated.review_reason || updated.resolution_note || t.common.notAvailable
        );
        if (onResolved) await onResolved();
        return;
      }

      setResolvedTicket(updated);
      if (onResolved) await onResolved();
    } catch (err) {
      if (err instanceof ApiError && (err.code === "RATE_LIMIT" || err.code === "TIMEOUT")) {
        setError(t.errors.rateLimitOrTimeout);
      } else if (err instanceof ApiError && err.code === "OFFLINE") {
        setError(t.errors.offline);
      } else {
        setError(err?.message || t.errors.offline);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="citizen-drawer-backdrop" onClick={onClose}>
      <div
        className="card resolve-modal-card"
        role="dialog"
        aria-modal="true"
        aria-label={formatTemplate(to.resolvePrompt, { id: ticket?.id })}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="row-between">
          <h3 style={{ margin: 0, fontSize: "1.05rem", fontWeight: 800 }}>
            {formatTemplate(to.resolvePrompt, { id: ticket?.id })}
          </h3>
          <button type="button" className="btn btn-outline" onClick={onClose}>
            {to.cancel}
          </button>
        </div>

        {needsReviewReason ? (
          <div className="alert alert-warn" role="alert">
            <strong>{to.proofNeedsReview}</strong>
            <p style={{ margin: "6px 0 0" }}>{needsReviewReason}</p>
          </div>
        ) : resolvedTicket ? (
          <div className="form-group">
            <div className="alert alert-teal" role="status">
              {t.statuses.resolved} — #{resolvedTicket.id}
            </div>
            <BeforeAfterSlider
              beforeUrl={resolveAssetUrl(resolvedTicket.primary_photo_url || ticket?.primary_photo_url)}
              afterUrl={resolveAssetUrl(resolvedTicket.after_photo_url)}
              lang={lang}
            />
          </div>
        ) : (
          <form className="form-group" onSubmit={handleSubmit} noValidate>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              className="visually-hidden"
              onChange={handleFileChange}
              aria-label={to.afterPhotoLabel}
            />

            <button
              type="button"
              className="btn btn-outline"
              onClick={() => fileRef.current?.click()}
              disabled={submitting}
            >
              <UploadIcon size={18} />
              <span>{afterFile ? afterFile.name : to.afterPhotoLabel}</span>
            </button>

            {previewUrl && (
              <img
                src={previewUrl}
                alt={t.citizen.afterAlt}
                className="citizen-preview-img"
                style={{ borderRadius: "10px" }}
              />
            )}

            <div className="form-group">
              <label htmlFor="resolve-note" className="field-label">
                {to.resolutionNoteLabel}
              </label>
              <input
                id="resolve-note"
                type="text"
                className="pin-input"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={to.resolutionNotePlaceholder}
                disabled={submitting}
              />
            </div>

            {error && (
              <p className="alert alert-danger" role="alert" style={{ margin: 0 }}>
                {error}
              </p>
            )}

            <button type="submit" className="btn btn-teal btn-full" disabled={submitting}>
              {submitting ? t.common.loading : to.confirmResolve}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
