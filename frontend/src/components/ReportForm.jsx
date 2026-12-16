import React, { useEffect, useRef, useState } from "react";
import { submitReport, transcribeAudio } from "../api";
import { getText } from "../i18n";
import { AlertIcon, CameraIcon, CheckCircleIcon, MicIcon, PinIcon } from "./Icons";

const CATEGORY_HINTS = [
  { id: "pothole", icon: "🛣️" },
  { id: "garbage", icon: "🗑️" },
  { id: "waterlogging", icon: "💧" },
  { id: "streetlight", icon: "💡" },
  { id: "open_manhole", icon: "⚠️" },
];

function pickSupportedAudioMime() {
  if (typeof MediaRecorder === "undefined") return "";
  // Backend POST /transcribe accepts audio/webm or audio/wav.
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/wav"];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return "";
}

/**
 * Reference-aligned 3-step Citizen Reporting Flow (Image 2):
 * - Top numbered stepper (1 Report — 2 Details — 3 Confirm)
 * - Side-by-side Photo preview & GPS confirmation card
 * - Category hint selector tiles + Voice/Text toggle + Confirm & Submit
 */
export default function ReportForm({ lang = "en", onSuccess }) {
  const t = getText(lang);
  const tr = t.report;

  const [step, setStep] = useState(1);
  const [photoFile, setPhotoFile] = useState(null);
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState("");
  const [categoryHint, setCategoryHint] = useState("");

  const [gpsStatus, setGpsStatus] = useState("loading");
  const [gpsCoords, setGpsCoords] = useState({ lat: null, lng: null, accuracy: null });
  const [manualOpen, setManualOpen] = useState(false);
  const [manualLat, setManualLat] = useState("");
  const [manualLng, setManualLng] = useState("");

  const [inputMode, setInputMode] = useState("text"); // "voice" | "text"
  const [note, setNote] = useState("");

  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [transcribing, setTranscribing] = useState(false);
  const [voiceError, setVoiceError] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");

  const cameraInputRef = useRef(null);
  const galleryInputRef = useRef(null);
  const recorderRef = useRef(null);
  const streamRef = useRef(null);
  const chunksRef = useRef([]);
  const timerRef = useRef(null);

  const captureGps = () => {
    if (!("geolocation" in navigator)) {
      setGpsStatus("unavailable");
      setManualOpen(true);
      return;
    }

    setGpsStatus("loading");
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const { latitude, longitude, accuracy } = position.coords;
        setGpsCoords({
          lat: Number(latitude.toFixed(6)),
          lng: Number(longitude.toFixed(6)),
          accuracy: Math.round(accuracy),
        });
        setGpsStatus("ready");
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) setGpsStatus("denied");
        else if (err.code === err.TIMEOUT) setGpsStatus("timeout");
        else setGpsStatus("error");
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
      if (timerRef.current) clearInterval(timerRef.current);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
      }
    };
  }, []);

  const handlePhotoChange = (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (photoPreviewUrl) URL.revokeObjectURL(photoPreviewUrl);
    setPhotoFile(file);
    setPhotoPreviewUrl(URL.createObjectURL(file));
    setSubmitError("");
  };

  const clearPhoto = () => {
    if (photoPreviewUrl) URL.revokeObjectURL(photoPreviewUrl);
    setPhotoFile(null);
    setPhotoPreviewUrl("");
    if (cameraInputRef.current) cameraInputRef.current.value = "";
    if (galleryInputRef.current) galleryInputRef.current.value = "";
  };

  const stopTracks = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  };

  const startRecording = async () => {
    setVoiceError("");
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setVoiceError(tr.micUnsupported);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];

      const mimeType = pickSupportedAudioMime();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) chunksRef.current.push(event.data);
      };

      recorder.onstop = async () => {
        clearInterval(timerRef.current);
        timerRef.current = null;
        stopTracks();
        setRecording(false);

        const actualMime = recorder.mimeType || mimeType || "audio/webm";
        const normalizedMime = actualMime.includes("wav") ? "audio/wav" : "audio/webm";
        const ext = normalizedMime === "audio/wav" ? "wav" : "webm";
        const audioBlob = new Blob(chunksRef.current, { type: normalizedMime });

        if (audioBlob.size === 0) {
          setVoiceError(tr.micEmpty);
          return;
        }

        setTranscribing(true);
        try {
          const { text } = await transcribeAudio({
            audioBlob,
            filename: `voice-note.${ext}`,
          });
          setNote((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text));
        } catch (err) {
          setVoiceError(err.message || tr.micError);
        } finally {
          setTranscribing(false);
        }
      };

      recorderRef.current = recorder;
      recorder.start();
      setRecordSeconds(0);
      setRecording(true);
      timerRef.current = setInterval(() => setRecordSeconds((s) => s + 1), 1000);
    } catch (err) {
      stopTracks();
      setRecording(false);
      if (err && (err.name === "NotAllowedError" || err.name === "PermissionDeniedError")) {
        setVoiceError(tr.micDenied);
      } else {
        setVoiceError(tr.micError);
      }
    }
  };

  const stopRecording = () => {
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      recorderRef.current.stop();
    }
  };

  const resolveCoords = () => {
    if (gpsStatus === "ready" && gpsCoords.lat != null && gpsCoords.lng != null) {
      return { lat: gpsCoords.lat, lng: gpsCoords.lng };
    }
    const parsedLat = Number(manualLat);
    const parsedLng = Number(manualLng);
    if (
      manualLat.trim() !== "" &&
      manualLng.trim() !== "" &&
      Number.isFinite(parsedLat) &&
      Number.isFinite(parsedLng) &&
      parsedLat >= -90 &&
      parsedLat <= 90 &&
      parsedLng >= -180 &&
      parsedLng <= 180
    ) {
      return { lat: parsedLat, lng: parsedLng };
    }
    return null;
  };

  const coords = resolveCoords();

  const goToStep2 = () => {
    setSubmitError("");
    if (!photoFile) {
      setSubmitError(tr.missingPhoto);
      return;
    }
    if (!coords) {
      setSubmitError(tr.missingLocation);
      setManualOpen(true);
      return;
    }
    setStep(2);
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    setSubmitError("");

    if (!photoFile) {
      setSubmitError(tr.missingPhoto);
      setStep(1);
      return;
    }
    if (!coords) {
      setSubmitError(tr.missingLocation);
      setStep(1);
      setManualOpen(true);
      return;
    }

    const effectiveNote = note.trim()
      ? note.trim()
      : categoryHint
        ? t.categories[categoryHint] || categoryHint
        : "";

    setSubmitting(true);
    try {
      const result = await submitReport({
        photoFile,
        lat: coords.lat,
        lng: coords.lng,
        note: effectiveNote,
        language: lang,
      });
      onSuccess(result);
    } catch (err) {
      setSubmitError(err.message || "Failed to submit report.");
    } finally {
      setSubmitting(false);
    }
  };

  const gpsText =
    gpsStatus === "loading"
      ? tr.gpsDetecting
      : gpsStatus === "denied"
        ? tr.gpsDenied
        : gpsStatus === "timeout"
          ? tr.gpsTimeout
          : gpsStatus === "unavailable"
            ? tr.gpsUnavailable
            : tr.gpsError;

  return (
    <form className="card report-form" onSubmit={handleSubmit} noValidate>
      {/* Numbered 3-Step Stepper matching Image 2 */}
      <div className="stepper-bar" role="tablist" aria-label="Reporting steps">
        {[tr.wizardStep1, tr.wizardStep2, tr.wizardStep3].map((label, idx) => {
          const stepNum = idx + 1;
          const isActive = step === stepNum;
          const isDone = step > stepNum;
          return (
            <button
              key={label}
              type="button"
              className={`stepper-node ${isActive ? "is-active" : ""} ${isDone ? "is-done" : ""}`}
              onClick={() => {
                if (stepNum === 1 || (photoFile && coords)) setStep(stepNum);
              }}
            >
              <span className="stepper-circle">{stepNum}</span>
              <span className="stepper-label">{label.replace(/^\d+\.\s*/, "")}</span>
            </button>
          );
        })}
      </div>

      <div className="safety-banner">
        <AlertIcon size={16} />
        <span>{tr.safetyNote}</span>
      </div>

      {step === 1 && (
        <>
          {/* Side-by-side Capture + GPS grid */}
          <div className="capture-split">
            <div className="capture-panel">
              <label className="section-label">
                <CameraIcon size={16} /> {tr.photoLabel}
              </label>
              <input
                ref={cameraInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="sr-only"
                onChange={handlePhotoChange}
                aria-label={tr.takePhoto}
              />
              <input
                ref={galleryInputRef}
                type="file"
                accept="image/*"
                className="sr-only"
                onChange={handlePhotoChange}
                aria-label={tr.choosePhoto}
              />

              {photoPreviewUrl ? (
                <div className="photo-preview-wrap">
                  <img
                    src={photoPreviewUrl}
                    alt="Selected issue preview"
                    className="photo-preview"
                    decoding="async"
                  />
                  <button
                    type="button"
                    className="photo-remove-x"
                    onClick={clearPhoto}
                    disabled={submitting}
                    aria-label={tr.removePhoto}
                  >
                    &times;
                  </button>
                </div>
              ) : (
                <div className="capture-empty">
                  <button
                    type="button"
                    className="btn btn-outline btn-full"
                    onClick={() => cameraInputRef.current?.click()}
                    disabled={submitting}
                  >
                    <CameraIcon size={16} /> {tr.takePhoto}
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline btn-full"
                    onClick={() => galleryInputRef.current?.click()}
                    disabled={submitting}
                  >
                    {tr.choosePhoto}
                  </button>
                </div>
              )}
            </div>

            <div className="capture-panel">
              <div className="row-between">
                <label className="section-label">
                  <PinIcon size={16} /> {tr.gpsLabel}
                </label>
                <button
                  type="button"
                  className="btn btn-link"
                  onClick={captureGps}
                  disabled={gpsStatus === "loading" || submitting}
                >
                  {gpsStatus === "loading" ? tr.locating : tr.retryGps}
                </button>
              </div>

              <div className="gps-mini-map">
                <div className="gps-radar-ring" />
                <PinIcon size={24} />
              </div>

              <div className={`gps-box gps-${gpsStatus === "timeout" ? "error" : gpsStatus}`}>
                {gpsStatus === "ready" ? (
                  <p className="gps-coords">
                    <CheckCircleIcon size={15} />{" "}
                    <span className="mono">
                      {gpsCoords.lat}, {gpsCoords.lng}
                    </span>{" "}
                    <span className="muted">(±{gpsCoords.accuracy}m)</span>
                  </p>
                ) : (
                  <p className="gps-status-text">{gpsText}</p>
                )}
              </div>

              {gpsStatus !== "ready" && (
                <button
                  type="button"
                  className="btn btn-link manual-toggle"
                  onClick={() => setManualOpen((v) => !v)}
                >
                  {manualOpen ? tr.manualHide : tr.manualShow}
                </button>
              )}

              {manualOpen && gpsStatus !== "ready" && (
                <div className="manual-coords">
                  <input
                    type="number"
                    step="any"
                    placeholder={tr.latPlaceholder}
                    value={manualLat}
                    onChange={(e) => setManualLat(e.target.value)}
                    disabled={submitting}
                    aria-label={tr.latPlaceholder}
                  />
                  <input
                    type="number"
                    step="any"
                    placeholder={tr.lngPlaceholder}
                    value={manualLng}
                    onChange={(e) => setManualLng(e.target.value)}
                    disabled={submitting}
                    aria-label={tr.lngPlaceholder}
                  />
                </div>
              )}
            </div>
          </div>

          {submitError && (
            <p className="alert alert-error" role="alert">
              {submitError}
            </p>
          )}

          <button type="button" className="btn btn-teal btn-full" onClick={goToStep2}>
            {t.nextStep}
          </button>
        </>
      )}

      {step === 2 && (
        <>
          <div className="form-section">
            <label className="section-label">{t.home.step2Title}</label>
            <div className="category-tile-grid">
              {CATEGORY_HINTS.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  className={`category-tile ${categoryHint === cat.id ? "is-selected" : ""}`}
                  onClick={() => setCategoryHint((prev) => (prev === cat.id ? "" : cat.id))}
                >
                  <span className="tile-icon" aria-hidden="true">
                    {cat.icon}
                  </span>
                  <span className="tile-text">{t.categories[cat.id] || cat.id}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="form-section">
            <div className="row-between">
              <label className="section-label" htmlFor="issue-note">
                {tr.noteLabel}
              </label>
              <div className="mode-toggle" role="group" aria-label="Input mode">
                <button
                  type="button"
                  className={`lang-btn ${inputMode === "voice" ? "is-active" : ""}`}
                  onClick={() => setInputMode("voice")}
                >
                  <MicIcon size={13} /> Voice
                </button>
                <button
                  type="button"
                  className={`lang-btn ${inputMode === "text" ? "is-active" : ""}`}
                  onClick={() => setInputMode("text")}
                >
                  Text
                </button>
              </div>
            </div>

            {inputMode === "voice" && (
              <div className="voice-recorder-card">
                <button
                  type="button"
                  className={`btn btn-mic ${recording ? "is-recording" : ""}`}
                  onClick={recording ? stopRecording : startRecording}
                  disabled={transcribing || submitting}
                >
                  <MicIcon size={15} />
                  {transcribing
                    ? tr.transcribing
                    : recording
                      ? `${tr.micStop} (${recordSeconds}s)`
                      : tr.micStart}
                </button>
                <div className={`waveform-bars ${recording ? "is-active" : ""}`} aria-hidden="true">
                  {Array.from({ length: 14 }).map((_, i) => (
                    <span key={i} style={{ animationDelay: `${i * 70}ms` }} />
                  ))}
                </div>
              </div>
            )}

            <textarea
              id="issue-note"
              rows={3}
              maxLength={400}
              placeholder={tr.notePlaceholder}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              disabled={submitting}
            />

            {voiceError && (
              <p className="alert alert-warn" role="alert">
                {voiceError}
              </p>
            )}
          </div>

          <div className="button-grid wizard-nav">
            <button type="button" className="btn btn-outline" onClick={() => setStep(1)}>
              {t.back}
            </button>
            <button
              type="button"
              className="btn btn-teal wizard-next"
              onClick={() => setStep(3)}
              disabled={recording || transcribing}
            >
              {t.nextStep}
            </button>
          </div>
        </>
      )}

      {step === 3 && (
        <>
          <div className="confirm-summary">
            <h3 className="section-heading">{tr.reviewHeading}</h3>
            {photoPreviewUrl && (
              <img src={photoPreviewUrl} alt="Confirm upload" className="confirm-thumb" />
            )}
            <dl className="result-metrics">
              <div className="metric">
                <dt>{tr.photoLabel}</dt>
                <dd>{tr.reviewChecklistPhoto}</dd>
              </div>
              <div className="metric">
                <dt>{tr.reviewChecklistGps}</dt>
                <dd className="mono">
                  {coords?.lat}, {coords?.lng}
                </dd>
              </div>
            </dl>
            <p className="muted">
              <strong>{tr.reviewChecklistNote}:</strong>{" "}
              {note.trim() || (categoryHint ? t.categories[categoryHint] : tr.noNoteProvided)}
            </p>
          </div>

          {submitError && (
            <p className="alert alert-error" role="alert">
              {submitError}
            </p>
          )}

          <div className="button-grid wizard-nav">
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => setStep(2)}
              disabled={submitting}
            >
              {t.back}
            </button>
            <button type="submit" className="btn btn-teal wizard-next" disabled={submitting}>
              {submitting ? tr.submitting : tr.submit}
            </button>
          </div>
        </>
      )}
    </form>
  );
}
