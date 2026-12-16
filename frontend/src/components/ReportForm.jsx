import React, { useEffect, useRef, useState } from "react";
import { submitReport, transcribeAudio } from "../api";

// Choose a MediaRecorder MIME type supported by the current mobile/desktop browser.
function pickSupportedAudioMime() {
  if (typeof MediaRecorder === "undefined") return "";
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return "";
}

/**
 * Screen 1: Mobile-first Citizen Issue Report Form.
 * Captures photo + auto GPS + multilingual text or voice note -> POST /reports.
 */
export default function ReportForm({ onSuccess }) {
  const [photoFile, setPhotoFile] = useState(null);
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState("");

  // GPS state: "loading" | "ready" | "denied" | "unavailable" | "error"
  const [gpsStatus, setGpsStatus] = useState("loading");
  const [gpsCoords, setGpsCoords] = useState({ lat: null, lng: null, accuracy: null });
  const [gpsMessage, setGpsMessage] = useState("Detecting your location...");
  const [manualOpen, setManualOpen] = useState(false);
  const [manualLat, setManualLat] = useState("");
  const [manualLng, setManualLng] = useState("");

  const [note, setNote] = useState("");

  // Voice recording & transcription state
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [transcribing, setTranscribing] = useState(false);
  const [voiceError, setVoiceError] = useState("");

  // Form submission state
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
      setGpsMessage("Browser geolocation is not supported on this device.");
      setManualOpen(true);
      return;
    }

    setGpsStatus("loading");
    setGpsMessage("Capturing GPS coordinates...");

    navigator.geolocation.getCurrentPosition(
      (position) => {
        const { latitude, longitude, accuracy } = position.coords;
        setGpsCoords({
          lat: Number(latitude.toFixed(6)),
          lng: Number(longitude.toFixed(6)),
          accuracy: Math.round(accuracy),
        });
        setGpsStatus("ready");
        setGpsMessage("GPS locked");
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          setGpsStatus("denied");
          setGpsMessage(
            "Location permission was denied. Enable location access and tap Retry GPS, or enter coordinates manually."
          );
        } else if (err.code === err.TIMEOUT) {
          setGpsStatus("error");
          setGpsMessage("GPS timed out. Move to an open area and tap Retry GPS.");
        } else {
          setGpsStatus("error");
          setGpsMessage("Could not determine location. Tap Retry GPS or enter manually.");
        }
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 }
    );
  };

  useEffect(() => {
    captureGps();
  }, []);

  // Clean up object URLs and active audio streams on unmount.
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
      setVoiceError("Voice recording is not supported in this browser. Please type your note.");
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
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onstop = async () => {
        clearInterval(timerRef.current);
        timerRef.current = null;
        stopTracks();
        setRecording(false);

        const actualMime = recorder.mimeType || mimeType || "audio/webm";
        const ext = actualMime.includes("mp4") ? "m4a" : actualMime.includes("ogg") ? "ogg" : "webm";
        const audioBlob = new Blob(chunksRef.current, { type: actualMime });

        if (audioBlob.size === 0) {
          setVoiceError("Recorded audio was empty. Please try speaking again.");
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
          setVoiceError(err.message || "Could not transcribe audio.");
        } finally {
          setTranscribing(false);
        }
      };

      recorderRef.current = recorder;
      recorder.start();
      setRecordSeconds(0);
      setRecording(true);
      timerRef.current = setInterval(() => {
        setRecordSeconds((s) => s + 1);
      }, 1000);
    } catch (err) {
      stopTracks();
      setRecording(false);
      if (err && (err.name === "NotAllowedError" || err.name === "PermissionDeniedError")) {
        setVoiceError("Microphone permission denied. Enable mic access or type your note.");
      } else {
        setVoiceError("Could not start microphone recording.");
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

  const handleSubmit = async (event) => {
    event.preventDefault();
    setSubmitError("");

    if (!photoFile) {
      setSubmitError("Please take or choose a photo of the issue.");
      return;
    }

    const coords = resolveCoords();
    if (!coords) {
      setSubmitError(
        "Location is missing. Tap Retry GPS (allow location permission) or enter coordinates manually."
      );
      setManualOpen(true);
      return;
    }

    setSubmitting(true);
    try {
      const result = await submitReport({
        photoFile,
        lat: coords.lat,
        lng: coords.lng,
        note,
      });
      onSuccess(result);
    } catch (err) {
      setSubmitError(err.message || "Failed to submit report. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form className="card report-form" onSubmit={handleSubmit} noValidate>
      <div className="form-section">
        <label className="section-label">1. Issue Photo *</label>
        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="sr-only"
          onChange={handlePhotoChange}
          aria-label="Take a photo with camera"
        />
        <input
          ref={galleryInputRef}
          type="file"
          accept="image/*"
          className="sr-only"
          onChange={handlePhotoChange}
          aria-label="Choose a photo from device"
        />

        {photoPreviewUrl ? (
          <div className="photo-preview-wrap">
            <img
              src={photoPreviewUrl}
              alt="Selected issue preview"
              className="photo-preview"
            />
            <div className="photo-actions">
              <span className="muted photo-name">{photoFile?.name}</span>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={clearPhoto}
                disabled={submitting}
              >
                Remove
              </button>
            </div>
          </div>
        ) : (
          <div className="button-grid">
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => cameraInputRef.current?.click()}
              disabled={submitting}
            >
              Take Photo
            </button>
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => galleryInputRef.current?.click()}
              disabled={submitting}
            >
              Choose Photo
            </button>
          </div>
        )}
      </div>

      <div className="form-section">
        <div className="row-between">
          <label className="section-label">2. Location (GPS) *</label>
          <button
            type="button"
            className="btn btn-link"
            onClick={captureGps}
            disabled={gpsStatus === "loading" || submitting}
          >
            {gpsStatus === "loading" ? "Locating..." : "Retry GPS"}
          </button>
        </div>

        <div className={`gps-box gps-${gpsStatus}`}>
          {gpsStatus === "ready" ? (
            <p className="gps-coords">
              <strong>Locked:</strong>{" "}
              <span className="mono">
                {gpsCoords.lat}, {gpsCoords.lng}
              </span>{" "}
              <span className="muted">(±{gpsCoords.accuracy}m)</span>
            </p>
          ) : (
            <p className="gps-status-text">{gpsMessage}</p>
          )}
        </div>

        {gpsStatus !== "ready" && (
          <button
            type="button"
            className="btn btn-link manual-toggle"
            onClick={() => setManualOpen((v) => !v)}
          >
            {manualOpen ? "Hide manual coordinates" : "Enter coordinates manually"}
          </button>
        )}

        {manualOpen && gpsStatus !== "ready" && (
          <div className="manual-coords">
            <input
              type="number"
              step="any"
              placeholder="Latitude (e.g. 12.9716)"
              value={manualLat}
              onChange={(e) => setManualLat(e.target.value)}
              disabled={submitting}
              aria-label="Manual latitude"
            />
            <input
              type="number"
              step="any"
              placeholder="Longitude (e.g. 77.5946)"
              value={manualLng}
              onChange={(e) => setManualLng(e.target.value)}
              disabled={submitting}
              aria-label="Manual longitude"
            />
          </div>
        )}
      </div>

      <div className="form-section">
        <div className="row-between">
          <label className="section-label" htmlFor="issue-note">
            3. Short Note (any language)
          </label>
          <button
            type="button"
            className={`btn btn-mic ${recording ? "is-recording" : ""}`}
            onClick={recording ? stopRecording : startRecording}
            disabled={transcribing || submitting}
          >
            {transcribing
              ? "Transcribing..."
              : recording
                ? `Stop (${recordSeconds}s)`
                : "Mic Voice Note"}
          </button>
        </div>

        <textarea
          id="issue-note"
          rows={3}
          maxLength={400}
          placeholder="Describe the issue (e.g. open manhole near bus stop, waterlogging on 4th cross)..."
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

      {submitError && (
        <p className="alert alert-error" role="alert">
          {submitError}
        </p>
      )}

      <button
        type="submit"
        className="btn btn-primary btn-full"
        disabled={submitting || transcribing || recording}
      >
        {submitting ? "Analyzing & Submitting..." : "Submit Report"}
      </button>
    </form>
  );
}
