import React, { useEffect, useRef, useState } from "react";
import { ApiError, submitReport, transcribeAudio } from "../shared/api";
import {
  AlertIcon,
  CameraIcon,
  MicIcon,
  PinIcon,
  RefreshIcon,
  UploadIcon,
} from "../shared/icons";
import { formatTemplate, getText } from "../shared/i18n/index.js";
import { compressImageToWidth } from "../shared/imageCompress";
import ResultCard from "./ResultCard";

function pickAudioMime() {
  if (typeof MediaRecorder === "undefined") return "";
  for (const mime of ["audio/webm;codecs=opus", "audio/webm", "audio/wav"]) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return "";
}

/**
 * Citizen Report Screen (C1–C4 and C8):
 * - C1: Photo (camera or file) + auto GPS ("GPS locked, within N m" or denied + Retry) + note
 * - C2: MediaRecorder voice note -> POST /transcribe (fallback: "Could not transcribe, please type")
 * - C3: Submit -> POST /reports with loading skeleton & ~1280px compression
 * - C4: ResultCard with decision banner, severity, reasons, soft fake_flags, SLA
 * - C8: Missing photo, GPS denied, offline + retry, 429/timeout ("Try again in a minute")
 */
export default function ReportPage({ lang = "en", onOpenMap }) {
  const t = getText(lang);
  const tc = t.citizen;

  const [photoFile, setPhotoFile] = useState(null);
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState("");
  const [preparingPhoto, setPreparingPhoto] = useState(false);
  const [photoError, setPhotoError] = useState("");

  const [gpsStatus, setGpsStatus] = useState("loading"); // loading | locked | denied | unavailable
  const [gpsCoords, setGpsCoords] = useState({ lat: null, lng: null, accuracy: null });

  const [note, setNote] = useState("");
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [voiceError, setVoiceError] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [submitErrorCode, setSubmitErrorCode] = useState("");
  const [resultData, setResultData] = useState(null);

  const cameraInputRef = useRef(null);
  const fileInputRef = useRef(null);
  const noteInputRef = useRef(null);
  const errorBannerRef = useRef(null);
  const recorderRef = useRef(null);
  const streamRef = useRef(null);
  const chunksRef = useRef([]);

  const captureGps = () => {
    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      setGpsStatus("unavailable");
      return;
    }
    setGpsStatus("loading");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGpsCoords({
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
          accuracy: Math.max(1, Math.round(pos.coords.accuracy || 10)),
        });
        setGpsStatus("locked");
      },
      (err) => {
        if (err && err.code === err.PERMISSION_DENIED) {
          setGpsStatus("denied");
        } else {
          setGpsStatus("unavailable");
        }
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 }
    );
  };

  useEffect(() => {
    captureGps();
  }, []);

  useEffect(() => {
    return () => {
      if (photoPreviewUrl) URL.revokeObjectURL(photoPreviewUrl);
    };
  }, [photoPreviewUrl]);

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
      }
    };
  }, []);

  const handlePhotoSelected = async (event) => {
    const rawFile = event.target.files?.[0];
    event.target.value = "";
    if (!rawFile) return;

    setPhotoError("");
    setSubmitError("");
    setPreparingPhoto(true);
    try {
      const compressed = await compressImageToWidth(rawFile, 1280);
      if (photoPreviewUrl) URL.revokeObjectURL(photoPreviewUrl);
      setPhotoFile(compressed);
      setPhotoPreviewUrl(URL.createObjectURL(compressed));
    } finally {
      setPreparingPhoto(false);
    }
  };

  const clearPhoto = () => {
    if (photoPreviewUrl) URL.revokeObjectURL(photoPreviewUrl);
    setPhotoFile(null);
    setPhotoPreviewUrl("");
  };

  const stopMicStream = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  };

  const toggleVoiceRecording = async () => {
    if (recording && recorderRef.current) {
      recorderRef.current.stop();
      setRecording(false);
      return;
    }

    setVoiceError("");
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setVoiceError(t.errors.transcribeFailed);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const mimeType = pickAudioMime();
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      chunksRef.current = [];

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          chunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        stopMicStream();
        const resolvedMime = recorder.mimeType || mimeType || "audio/webm";
        const ext = resolvedMime.includes("wav") ? "wav" : "webm";
        const blob = new Blob(chunksRef.current, { type: resolvedMime });
        chunksRef.current = [];

        if (blob.size === 0) {
          setVoiceError(t.errors.transcribeFailed);
          return;
        }

        setTranscribing(true);
        try {
          const res = await transcribeAudio({
            audioBlob: blob,
            filename: `voice-note.${ext}`,
          });
          setNote((prev) => (prev.trim() ? `${prev.trim()} ${res.transcript}` : res.transcript));
        } catch {
          setVoiceError(t.errors.transcribeFailed);
          noteInputRef.current?.focus();
        } finally {
          setTranscribing(false);
        }
      };

      recorderRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch {
      stopMicStream();
      setRecording(false);
      setVoiceError(t.errors.transcribeFailed);
    }
  };

  const performSubmit = async () => {
    setPhotoError("");
    setSubmitError("");
    setSubmitErrorCode("");

    if (!photoFile) {
      setPhotoError(t.errors.missingPhoto);
      cameraInputRef.current?.focus();
      return;
    }
    if (gpsStatus !== "locked" || !Number.isFinite(gpsCoords.lat) || !Number.isFinite(gpsCoords.lng)) {
      setSubmitError(gpsStatus === "denied" ? t.errors.gpsDenied : t.errors.gpsUnavailable);
      setSubmitErrorCode("GPS");
      return;
    }

    setSubmitting(true);
    try {
      const response = await submitReport({
        photoFile,
        lat: gpsCoords.lat,
        lng: gpsCoords.lng,
        note,
        language: lang,
      });
      setResultData(response);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === "RATE_LIMIT" || err.code === "TIMEOUT") {
          setSubmitError(t.errors.rateLimitOrTimeout);
          setSubmitErrorCode(err.code);
        } else if (err.code === "OFFLINE") {
          setSubmitError(t.errors.offline);
          setSubmitErrorCode("OFFLINE");
        } else {
          setSubmitError(err.message || t.errors.rateLimitOrTimeout);
          setSubmitErrorCode(err.code);
        }
      } else {
        setSubmitError(t.errors.offline);
        setSubmitErrorCode("OFFLINE");
      }
      errorBannerRef.current?.focus();
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = (event) => {
    event.preventDefault();
    performSubmit();
  };

  const handleReset = () => {
    clearPhoto();
    setNote("");
    setPhotoError("");
    setVoiceError("");
    setSubmitError("");
    setSubmitErrorCode("");
    setResultData(null);
    captureGps();
  };

  if (resultData) {
    return (
      <ResultCard
        data={resultData}
        lang={lang}
        onReportAnother={handleReset}
        onOpenMap={onOpenMap}
      />
    );
  }

  return (
    <div className="citizen-report-stack">
      <section className="citizen-hero-card" aria-label={tc.heroTitle}>
        <img
          src="/images/hero-civic-street.jpg"
          alt={tc.heroPhotoAlt}
          width={960}
          height={540}
          fetchPriority="high"
          decoding="async"
          className="citizen-hero-img"
        />
        <div className="citizen-hero-overlay">
          <span className="citizen-hero-eyebrow">{tc.heroEyebrow}</span>
          <h2 className="citizen-hero-title">{tc.heroTitle}</h2>
          <p className="citizen-hero-sub">{tc.heroSub}</p>
        </div>
      </section>

      <div className="step-progress-strip" aria-label={tc.reportHeading}>
        <span className={`step-pill ${photoFile ? "is-done" : "is-active"}`}>{tc.stepPhoto}</span>
        <span className={`step-pill ${gpsStatus === "locked" ? "is-done" : ""}`}>{tc.stepGps}</span>
        <span className={`step-pill ${note.trim() ? "is-done" : ""}`}>{tc.stepNote}</span>
      </div>

      <form className="card citizen-form" onSubmit={handleSubmit} noValidate>
        <h2 className="citizen-heading">{tc.reportHeading}</h2>

      {/* C1: Photo capture / file upload */}
      <fieldset className="form-fieldset">
        <legend className="field-label">
          {tc.photoLabel} <span aria-hidden="true">*</span>
        </legend>

        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="visually-hidden"
          onChange={handlePhotoSelected}
          aria-label={tc.takePhoto}
        />
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="visually-hidden"
          onChange={handlePhotoSelected}
          aria-label={tc.chooseFile}
        />

        {photoPreviewUrl ? (
          <div className="photo-preview-card">
            <img
              src={photoPreviewUrl}
              alt={tc.selectedPhotoAlt}
              className="citizen-preview-img"
            />
            <div className="row-between photo-preview-bar">
              <span className="muted photo-filename">{photoFile?.name || "photo.jpg"}</span>
              <button type="button" className="btn btn-outline" onClick={clearPhoto}>
                {tc.changePhoto}
              </button>
            </div>
          </div>
        ) : (
          <div className="photo-btn-grid">
            <button
              type="button"
              className="btn btn-teal"
              onClick={() => cameraInputRef.current?.click()}
              disabled={preparingPhoto || submitting}
            >
              <CameraIcon size={18} />
              <span>{tc.takePhoto}</span>
            </button>
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => fileInputRef.current?.click()}
              disabled={preparingPhoto || submitting}
            >
              <UploadIcon size={18} />
              <span>{tc.chooseFile}</span>
            </button>
          </div>
        )}

        {preparingPhoto && (
          <p className="muted" role="status" style={{ margin: "6px 0 0" }}>
            {tc.compressingPhoto}
          </p>
        )}
        {photoError && (
          <p className="alert alert-danger" role="alert" style={{ margin: "8px 0 0" }}>
            {photoError}
          </p>
        )}
      </fieldset>

      {/* C1 + C8: Auto GPS + clear denied state + Retry button */}
      <div className="form-group">
        <div className="row-between">
          <span className="field-label">{tc.gpsLabel}</span>
          <button
            type="button"
            className="btn btn-outline"
            onClick={captureGps}
            disabled={gpsStatus === "loading" || submitting}
          >
            <RefreshIcon size={16} />
            <span>{tc.retryGps}</span>
          </button>
        </div>

        {gpsStatus === "loading" && (
          <div className="gps-status-box">
            <PinIcon size={18} />
            <span>{tc.gpsLocating}</span>
          </div>
        )}

        {gpsStatus === "locked" && (
          <div className="gps-status-box is-locked">
            <PinIcon size={18} />
            <span>{formatTemplate(tc.gpsLocked, { m: gpsCoords.accuracy })}</span>
          </div>
        )}

        {(gpsStatus === "denied" || gpsStatus === "unavailable") && (
          <div className="alert alert-danger row-between" role="alert">
            <div className="row-wrap">
              <AlertIcon size={18} />
              <span>{gpsStatus === "denied" ? t.errors.gpsDenied : t.errors.gpsUnavailable}</span>
            </div>
          </div>
        )}
      </div>

      {/* C2: Note + Voice Note via MediaRecorder -> POST /transcribe */}
      <div className="form-group">
        <div className="row-between">
          <label htmlFor="citizen-note" className="field-label">
            {tc.noteLabel}
          </label>
          <button
            type="button"
            className={`btn ${recording ? "btn-danger" : "btn-outline"}`}
            onClick={toggleVoiceRecording}
            disabled={transcribing || submitting}
            aria-pressed={recording}
          >
            <MicIcon size={16} />
            <span>{recording ? tc.micStop : tc.micStart}</span>
          </button>
        </div>

        {recording && (
          <div className="voice-wave-pill" role="status" aria-live="polite">
            <span className="voice-wave-bars" aria-hidden="true">
              <span />
              <span />
              <span />
              <span />
            </span>
            <span>{tc.recordingLive}</span>
          </div>
        )}
        {transcribing && (
          <p className="muted" role="status" style={{ margin: "0 0 6px" }}>
            {tc.transcribing}
          </p>
        )}
        {voiceError && (
          <p className="alert alert-warn" role="alert" style={{ margin: "0 0 8px" }}>
            {voiceError}
          </p>
        )}

        <textarea
          ref={noteInputRef}
          id="citizen-note"
          name="note"
          rows={3}
          className="citizen-textarea"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={tc.notePlaceholder}
          disabled={submitting}
        />
      </div>

      {/* C8: Offline / 429 / Timeout error with retry */}
      {submitError && (
        <div
          ref={errorBannerRef}
          tabIndex={-1}
          className="alert alert-danger row-between"
          role="alert"
        >
          <span>{submitError}</span>
          {(submitErrorCode === "OFFLINE" ||
            submitErrorCode === "RATE_LIMIT" ||
            submitErrorCode === "TIMEOUT") && (
            <button type="button" className="btn btn-outline" onClick={performSubmit}>
              {t.common.retry}
            </button>
          )}
        </div>
      )}

      {/* C3: Submit with loading skeleton */}
      {submitting ? (
        <div className="submit-loading-wrap" aria-live="polite">
          <div className="skeleton-block" />
          <p className="muted" style={{ margin: 0, textAlign: "center" }}>
            {tc.submitting}
          </p>
        </div>
      ) : (
        <button type="submit" className="btn btn-teal btn-full" disabled={preparingPhoto}>
          {tc.submit}
        </button>
      )}
    </form>
    </div>
  );
}
