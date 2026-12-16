import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import {
  computeAnalytics,
  computeSlaBuckets,
  computeWardBreakdown,
  extractTicketReasons,
  fetchTicketDetail,
  fetchTickets,
  formatShortTimestamp,
  formatSlaRemaining,
  getSeverityColor,
  getTimelineStage,
  resolveAssetUrl,
  sortTicketsForDashboard,
  updateTicketStatus,
} from "../api";
import { formatTemplate, getText } from "../i18n";
import BeforeAfterSlider from "./BeforeAfterSlider";
import { AlertIcon, CheckCircleIcon, ClockIcon } from "./Icons";

const STATUS_KEYS = ["open", "assigned", "in_progress", "resolved"];

function CategoryDonut({ categoryCounts, total, labels }) {
  const entries = Object.entries(categoryCounts).sort((a, b) => b[1] - a[1]);
  const palette = ["#0B2239", "#00A99D", "#F97316", "#EF4444", "#EAB308", "#3B82F6", "#22C55E"];

  if (total === 0) return <p className="muted">No ticket data yet.</p>;

  let offset = 0;
  const radius = 38;
  const circumference = 2 * Math.PI * radius;

  return (
    <div className="donut-wrap">
      <svg width="118" height="118" viewBox="0 0 100 100" aria-label="Category distribution">
        <circle cx="50" cy="50" r={radius} fill="none" stroke="#E5E7EB" strokeWidth="14" />
        {entries.map(([cat, count], idx) => {
          const slice = (count / total) * circumference;
          const el = (
            <circle
              key={cat}
              cx="50"
              cy="50"
              r={radius}
              fill="none"
              stroke={palette[idx % palette.length]}
              strokeWidth="14"
              strokeDasharray={`${slice} ${circumference}`}
              strokeDashoffset={-offset}
              transform="rotate(-90 50 50)"
            />
          );
          offset += slice;
          return el;
        })}
        <text x="50" y="54" textAnchor="middle" fontSize="14" fontWeight="700" fill="#0B2239">
          {total}
        </text>
      </svg>
      <ul className="donut-legend">
        {entries.map(([cat, count], idx) => (
          <li key={cat}>
            <span className="dot" style={{ background: palette[idx % palette.length] }} />
            <span>{labels[cat] || cat}</span>
            <strong>{count}</strong>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ConfidenceRing({ confidence }) {
  if (typeof confidence !== "number" || confidence <= 0) return null;
  const pct = Math.round(confidence * 100);
  const r = 24;
  const c = 2 * Math.PI * r;
  const dash = (pct / 100) * c;
  return (
    <div className="confidence-ring-wrap" title="Model confidence">
      <svg width="64" height="64" viewBox="0 0 60 60">
        <circle cx="30" cy="30" r={r} fill="none" stroke="#E5E7EB" strokeWidth="6" />
        <circle
          cx="30"
          cy="30"
          r={r}
          fill="none"
          stroke="#00A99D"
          strokeWidth="6"
          strokeDasharray={`${dash} ${c}`}
          strokeLinecap="round"
          transform="rotate(-90 30 30)"
        />
        <text x="30" y="34" textAnchor="middle" fontSize="12" fontWeight="700" fill="#0B2239">
          {pct}%
        </text>
      </svg>
    </div>
  );
}

function RadiusClusterMap({ masterTicket }) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);

  useEffect(() => {
    if (!containerRef.current || !masterTicket) return undefined;
    const lat = Number(masterTicket.lat);
    const lng = Number(masterTicket.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return undefined;

    if (mapRef.current) {
      mapRef.current.remove();
      mapRef.current = null;
    }

    const map = L.map(containerRef.current, {
      center: [lat, lng],
      zoom: 17,
      zoomControl: true,
    });
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap",
      maxZoom: 19,
    }).addTo(map);

    const radiusM = masterTicket.danger ? 20 : 50;
    L.circle([lat, lng], {
      radius: radiusM,
      color: "#00A99D",
      dashArray: "6 4",
      fillColor: "#00A99D",
      fillOpacity: 0.16,
    }).addTo(map);

    L.circleMarker([lat, lng], {
      radius: 10,
      color: "#FFFFFF",
      weight: 2,
      fillColor: masterTicket.danger ? "#EF4444" : "#00A99D",
      fillOpacity: 1,
    })
      .bindPopup(`Master #${masterTicket.id} (${masterTicket.report_count ?? 1} reports)`)
      .addTo(map);

    for (const rep of masterTicket.reports || []) {
      const rLat = Number(rep.lat);
      const rLng = Number(rep.lng);
      if (!Number.isFinite(rLat) || !Number.isFinite(rLng)) continue;
      L.circleMarker([rLat, rLng], {
        radius: 5,
        color: "#FFFFFF",
        weight: 1.5,
        fillColor: "#0B2239",
        fillOpacity: 0.9,
      }).addTo(map);
    }

    setTimeout(() => map.invalidateSize(), 0);
    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, [masterTicket]);

  return <div ref={containerRef} className="cluster-leaflet-map" aria-label="Deduplication radius map" />;
}

/**
 * Ward Officer Command Dashboard (Images 3, 4, 6, 7):
 * - Midnight Navy sidebar with city skyline SVG & live badges
 * - 6 KPI cards derived strictly from backend data
 * - Priority Queue + clickable 3-column Issue Detail & AI Analysis + Proof-of-Fix
 * - Duplicate Clusters split view with 50m/20m radius map
 * - Live Analytics (Category Donut, Severity bars, Ward breakdown, SLA Overview)
 */
export default function OfficerDashboard({
  lang = "en",
  refreshSignal = 0,
  onTicketsLoaded,
  onRunDemo,
  onOpenEvidence,
}) {
  const t = getText(lang);
  const to = t.officer;
  const tt = t.track;

  const [section, setSection] = useState("queue"); // "queue" | "detail" | "duplicates" | "analytics"
  const [tickets, setTickets] = useState([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [busyId, setBusyId] = useState(null);
  const [cardError, setCardError] = useState({});

  const [resolvingId, setResolvingId] = useState(null);
  const [afterFile, setAfterFile] = useState(null);
  const [resolutionNote, setResolutionNote] = useState("");

  const [detailTicket, setDetailTicket] = useState(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const [selectedMasterId, setSelectedMasterId] = useState(null);
  const [masterDetail, setMasterDetail] = useState(null);
  const [loadingMaster, setLoadingMaster] = useState(false);

  const loadTickets = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await fetchTickets();
      setTickets(data);
      if (onTicketsLoaded) onTicketsLoaded(data);
    } catch (err) {
      setError(err.message || "Could not load officer ticket queue.");
    } finally {
      setLoading(false);
    }
  }, [onTicketsLoaded]);

  useEffect(() => {
    loadTickets();
  }, [loadTickets, refreshSignal]);

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 10000);
    return () => clearInterval(id);
  }, []);

  const sortedTickets = useMemo(() => sortTicketsForDashboard(tickets), [tickets]);
  const analytics = useMemo(() => computeAnalytics(tickets, nowMs), [tickets, nowMs]);
  const slaBuckets = useMemo(() => computeSlaBuckets(tickets, nowMs), [tickets, nowMs]);
  const wardBars = useMemo(() => computeWardBreakdown(tickets), [tickets]);

  const filteredTickets = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return sortedTickets;
    return sortedTickets.filter((tk) =>
      [tk.id, tk.title, tk.category, tk.ward, tk.status]
        .map((v) => String(v || "").toLowerCase())
        .some((v) => v.includes(q))
    );
  }, [sortedTickets, search]);

  const clusterRanked = useMemo(
    () => [...tickets].sort((a, b) => Number(b.report_count ?? 1) - Number(a.report_count ?? 1)),
    [tickets]
  );

  useEffect(() => {
    if (section !== "duplicates" || clusterRanked.length === 0) return;
    const stillExists = clusterRanked.some((tk) => tk.id === selectedMasterId);
    const targetId = stillExists ? selectedMasterId : clusterRanked[0].id;
    if (targetId !== selectedMasterId) setSelectedMasterId(targetId);
    setLoadingMaster(true);
    fetchTicketDetail(targetId)
      .then((data) => setMasterDetail(data))
      .catch(() => setMasterDetail(null))
      .finally(() => setLoadingMaster(false));
  }, [section, clusterRanked, selectedMasterId]);

  const openIssueDetail = async (ticket) => {
    setDetailTicket(ticket);
    setSection("detail");
    setLoadingDetail(true);
    try {
      const full = await fetchTicketDetail(ticket.id);
      setDetailTicket(full);
    } catch {
      // Keep list-level ticket if detail fetch fails.
    } finally {
      setLoadingDetail(false);
    }
  };

  const handleStatusChange = async (ticket, nextStatus) => {
    if (nextStatus === "resolved") {
      setResolvingId(ticket.id);
      setAfterFile(null);
      setResolutionNote(ticket.resolution_note || "");
      setCardError((prev) => ({ ...prev, [ticket.id]: "" }));
      return;
    }

    setBusyId(ticket.id);
    setCardError((prev) => ({ ...prev, [ticket.id]: "" }));
    try {
      const updated = await updateTicketStatus(ticket.id, { status: nextStatus });
      setTickets((prev) => prev.map((tk) => (tk.id === ticket.id ? { ...tk, ...updated } : tk)));
      if (detailTicket && detailTicket.id === ticket.id) {
        setDetailTicket((prev) => ({ ...prev, ...updated }));
      }
    } catch (err) {
      setCardError((prev) => ({
        ...prev,
        [ticket.id]: err.message || `Failed to move ticket to ${nextStatus}.`,
      }));
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmResolve = async (event, ticketId) => {
    event.preventDefault();
    setBusyId(ticketId);
    setCardError((prev) => ({ ...prev, [ticketId]: "" }));
    try {
      const updated = await updateTicketStatus(ticketId, {
        status: "resolved",
        resolutionNote,
        afterPhotoFile: afterFile,
      });
      setTickets((prev) => prev.map((tk) => (tk.id === ticketId ? { ...tk, ...updated } : tk)));
      if (detailTicket && detailTicket.id === ticketId) {
        setDetailTicket((prev) => ({ ...prev, ...updated }));
      }
      setResolvingId(null);
      setAfterFile(null);
      setResolutionNote("");
    } catch (err) {
      setCardError((prev) => ({
        ...prev,
        [ticketId]: err.message || "Failed to resolve ticket.",
      }));
    } finally {
      setBusyId(null);
    }
  };

  const breachedCount = slaBuckets.overdue;

  return (
    <section className="command-layout">
      <aside className="command-sidebar" aria-label="Officer command sections">
        <p className="sidebar-title">{to.heading}</p>
        <div className="sidebar-nav">
          <button
            type="button"
            className={`sidebar-btn ${section === "queue" || section === "detail" ? "is-active" : ""}`}
            onClick={() => setSection("queue")}
          >
            <span>{to.navQueue}</span>
            <span className="sidebar-count">{tickets.length}</span>
          </button>
          <button
            type="button"
            className={`sidebar-btn ${section === "duplicates" ? "is-active" : ""}`}
            onClick={() => setSection("duplicates")}
          >
            <span>{to.navDuplicates}</span>
            <span className="sidebar-count">{analytics.duplicatesMerged}</span>
          </button>
          {onOpenEvidence && (
            <button type="button" className="sidebar-btn" onClick={onOpenEvidence}>
              <span>{t.tabReview}</span>
            </button>
          )}
          <button
            type="button"
            className={`sidebar-btn ${section === "analytics" ? "is-active" : ""}`}
            onClick={() => setSection("analytics")}
          >
            <span>{to.navAnalytics}</span>
          </button>
        </div>

        {/* Subtle skyline SVG matching reference sidebar footer */}
        <svg className="sidebar-skyline" viewBox="0 0 200 44" fill="none" aria-hidden="true">
          <path
            d="M0 44V26h14v-8h12v12h10V14h16v18h10V8h18v24h12V18h14v16h12V10h16v24h14V20h14v12h16v-6h18v18H0z"
            fill="rgba(255,255,255,0.12)"
          />
        </svg>
      </aside>

      <div className="command-main">
        {/* 6 KPI Cards matching Image 6 */}
        <div className="kpi-grid kpi-grid-6">
          <div className="card kpi-card">
            <span className="kpi-label">{t.home.kpiTotalReports}</span>
            <strong className="kpi-value">{analytics.totalReports}</strong>
          </div>
          <div className="card kpi-card">
            <span className="kpi-label">{t.home.kpiActiveUnique}</span>
            <strong className="kpi-value">{analytics.activeUnique}</strong>
          </div>
          <div className="card kpi-card kpi-danger">
            <span className="kpi-label">{t.home.kpiCritical}</span>
            <strong className="kpi-value">{analytics.criticalCount}</strong>
          </div>
          <div className="card kpi-card kpi-teal">
            <span className="kpi-label">{t.home.kpiMerged}</span>
            <strong className="kpi-value">{analytics.duplicatesMerged}</strong>
          </div>
          <div className="card kpi-card">
            <span className="kpi-label">{to.slaCompliance}</span>
            <strong className="kpi-value">{analytics.slaCompliancePct}%</strong>
          </div>
          <div className="card kpi-card kpi-ok">
            <span className="kpi-label">{t.home.kpiResolved}</span>
            <strong className="kpi-value">{analytics.resolvedCount}</strong>
          </div>
        </div>

        {section !== "detail" && (
          <div className="card dashboard-header-card">
            <div className="row-between wrap-row">
              <div>
                <h2 className="dashboard-heading">{to.heading}</h2>
                <p className={`muted ${breachedCount > 0 ? "has-breached" : ""}`}>
                  {formatTemplate(to.summary, {
                    total: sortedTickets.length,
                    danger: analytics.criticalCount,
                    breached: breachedCount,
                  })}
                </p>
              </div>
              <button
                type="button"
                className="btn btn-outline btn-compact"
                onClick={loadTickets}
                disabled={loading}
              >
                {loading ? t.refreshing : t.refresh}
              </button>
            </div>
            {section === "queue" && (
              <input
                type="search"
                className="dashboard-search"
                placeholder={to.searchPlaceholder}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label={to.searchPlaceholder}
              />
            )}
          </div>
        )}

        {error && (
          <div className="card error-state" role="alert">
            <p className="alert alert-error">{error}</p>
            <button type="button" className="btn btn-outline btn-compact" onClick={loadTickets}>
              {t.retry}
            </button>
          </div>
        )}

        {section === "queue" && (
          <>
            {!loading && filteredTickets.length === 0 && !error && (
              <div className="card empty-state">
                <p className="empty-title">{to.emptyTitle}</p>
                <p className="muted">{to.emptyHint}</p>
                {onRunDemo && (
                  <button type="button" className="btn btn-demo btn-compact" onClick={onRunDemo}>
                    {t.runDemo}
                  </button>
                )}
              </div>
            )}

            <div className="ticket-list">
              {filteredTickets.map((ticket) => {
                const sla = formatSlaRemaining(ticket.sla_deadline, ticket.status, nowMs, lang);
                const isDangerPinned =
                  Boolean(ticket.danger) &&
                  ticket.status !== "resolved" &&
                  ticket.status !== "rejected";
                const priorityValue = Number(ticket.priority_score ?? ticket.priority ?? 0).toFixed(1);
                const beforeUrl = resolveAssetUrl(ticket.primary_photo_url);
                const afterUrl = resolveAssetUrl(ticket.after_photo_url);
                const isBusy = busyId === ticket.id;

                return (
                  <article
                    key={ticket.id}
                    className={`card ticket-card ${isDangerPinned ? "ticket-card-danger" : ""}`}
                  >
                    <div className="row-between wrap-row">
                      <div className="queue-title-group">
                        {beforeUrl && (
                          <img
                            src={beforeUrl}
                            alt=""
                            className="queue-thumb"
                            loading="lazy"
                            decoding="async"
                          />
                        )}
                        <div>
                          <span className="muted mono">#{ticket.id}</span>{" "}
                          <strong className="ticket-category">
                            {t.categories[ticket.category] || ticket.category}
                          </strong>
                          {ticket.title && <p className="ticket-title">{ticket.title}</p>}
                        </div>
                      </div>
                      <span
                        className={`sla-pill ${
                          sla.overdue
                            ? "sla-breached"
                            : ticket.status === "resolved"
                              ? "sla-resolved"
                              : "sla-active"
                        }`}
                      >
                        <ClockIcon size={13} /> {sla.label}
                      </span>
                    </div>

                    <div className="badge-row">
                      {isDangerPinned && <span className="badge badge-danger">{to.dangerPinned}</span>}
                      <span className={`badge badge-status-${ticket.status}`}>
                        {t.statuses[ticket.status] || ticket.status}
                      </span>
                      <span className="badge badge-neutral">
                        {to.priority} {priorityValue}
                      </span>
                      <span className="badge badge-neutral">
                        {t.report.severityPrefix} {ticket.severity}/5
                      </span>
                      <span className="badge badge-neutral">
                        {to.reports}: {ticket.report_count ?? 1}
                      </span>
                    </div>

                    <div className="row-between wrap-row">
                      <div
                        className="status-action-row"
                        role="group"
                        aria-label={`Status for ticket #${ticket.id}`}
                      >
                        {STATUS_KEYS.map((statusKey) => (
                          <button
                            key={statusKey}
                            type="button"
                            className={`pill-btn ${ticket.status === statusKey ? "is-active" : ""}`}
                            onClick={() => handleStatusChange(ticket, statusKey)}
                            disabled={isBusy}
                          >
                            {t.statuses[statusKey] || statusKey}
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        className="btn btn-link"
                        onClick={() => openIssueDetail(ticket)}
                      >
                        AI Analysis &amp; Proof &rarr;
                      </button>
                    </div>

                    {resolvingId === ticket.id && (
                      <form className="resolve-box" onSubmit={(e) => handleConfirmResolve(e, ticket.id)}>
                        <p className="section-label">{to.uploadResolve}</p>
                        <input
                          type="file"
                          accept="image/*"
                          onChange={(e) => setAfterFile(e.target.files?.[0] || null)}
                          disabled={isBusy}
                          aria-label={to.uploadResolve}
                        />
                        <input
                          type="text"
                          placeholder={to.resolutionPlaceholder}
                          value={resolutionNote}
                          onChange={(e) => setResolutionNote(e.target.value)}
                          disabled={isBusy}
                          aria-label={to.resolutionPlaceholder}
                        />
                        <div className="button-grid">
                          <button type="submit" className="btn btn-teal btn-compact" disabled={isBusy}>
                            {isBusy ? to.saving : to.confirmResolve}
                          </button>
                          <button
                            type="button"
                            className="btn btn-outline btn-compact"
                            onClick={() => setResolvingId(null)}
                            disabled={isBusy}
                          >
                            {t.cancel}
                          </button>
                        </div>
                      </form>
                    )}

                    {cardError[ticket.id] && (
                      <p className="alert alert-error" role="alert">
                        {cardError[ticket.id]}
                      </p>
                    )}

                    {(beforeUrl || afterUrl) && (
                      <div className="slider-wrap">
                        <BeforeAfterSlider lang={lang} beforeUrl={beforeUrl} afterUrl={afterUrl} />
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          </>
        )}

        {/* Issue Detail + AI Analysis + Timeline matching Images 3 & 7 */}
        {section === "detail" && detailTicket && (
          <div className="detail-workspace">
            <div className="card row-between wrap-row">
              <button
                type="button"
                className="btn btn-outline btn-compact"
                onClick={() => setSection("queue")}
              >
                &larr; {t.back}
              </button>
              <strong className="mono">
                Issue #{detailTicket.id} · {t.categories[detailTicket.category] || detailTicket.category}
              </strong>
              <span className={`badge badge-status-${detailTicket.status}`}>
                {t.statuses[detailTicket.status] || detailTicket.status}
              </span>
            </div>

            {loadingDetail && <p className="muted">{t.loadingScreen}</p>}

            <div className="detail-3col">
              <div className="card">
                <h3 className="section-heading">Evidence (Citizen Report)</h3>
                <BeforeAfterSlider
                  lang={lang}
                  beforeUrl={resolveAssetUrl(detailTicket.primary_photo_url)}
                  afterUrl={resolveAssetUrl(detailTicket.after_photo_url)}
                />
                <p className="muted mono">
                  Reported: {formatShortTimestamp(detailTicket.created_at)}
                </p>
              </div>

              <div className="card">
                <div className="row-between">
                  <h3 className="section-heading">AI Issue Analysis</h3>
                  <ConfidenceRing confidence={detailTicket.confidence} />
                </div>
                <div className="badge-row">
                  <span className="badge badge-neutral">
                    {t.categories[detailTicket.category] || detailTicket.category}
                  </span>
                  <span className={`badge ${detailTicket.danger ? "badge-danger" : "badge-warn"}`}>
                    {detailTicket.danger ? "CRITICAL" : `${t.report.severityPrefix} ${detailTicket.severity}/5`}
                  </span>
                </div>
                <ul className="check-reason-list">
                  {extractTicketReasons(detailTicket).map((r, idx) => (
                    <li key={`${idx}-${r}`}>
                      <CheckCircleIcon size={15} />
                      <span>{r}</span>
                    </li>
                  ))}
                </ul>
                {detailTicket.danger && (
                  <div className="safety-warning-card">
                    <AlertIcon size={18} />
                    <div>
                      <strong>Safety Warning</strong>
                      <p>Danger-to-life hazard: immediate dispatch required (4h SLA).</p>
                    </div>
                  </div>
                )}
              </div>

              <div className="card">
                <h3 className="section-heading">Risk &amp; SLA Timeline</h3>
                <dl className="evidence-dl">
                  <div>
                    <dt>Location</dt>
                    <dd className="mono">
                      {detailTicket.lat}, {detailTicket.lng}
                    </dd>
                  </div>
                  <div>
                    <dt>Ward</dt>
                    <dd>{detailTicket.ward || "—"}</dd>
                  </div>
                  <div>
                    <dt>Similar Reports</dt>
                    <dd>{Math.max(0, Number(detailTicket.report_count ?? 1) - 1)}</dd>
                  </div>
                  <div>
                    <dt>SLA Window</dt>
                    <dd>{detailTicket.sla_hours}h</dd>
                  </div>
                </dl>

                <ol className="timeline-list">
                  {[
                    tt.stageSubmitted,
                    tt.stageReview,
                    tt.stageAssigned,
                    tt.stageInProgress,
                    tt.stageResolved,
                  ].map((label, idx) => {
                    const stage = getTimelineStage(detailTicket);
                    return (
                      <li
                        key={label}
                        className={`timeline-step ${idx <= stage ? "is-done" : ""} ${idx === stage ? "is-current" : ""}`}
                      >
                        <span className="timeline-dot" aria-hidden="true" />
                        <span>{label}</span>
                      </li>
                    );
                  })}
                </ol>
              </div>
            </div>
          </div>
        )}

        {/* Duplicate Clusters Split-Screen matching Image 4 */}
        {section === "duplicates" && (
          <div className="card">
            <h3 className="section-heading">{to.dupTitle}</h3>
            <p className="muted">{to.dupSubtitle}</p>
            {clusterRanked.length === 0 ? (
              <p className="muted">{to.emptyTitle}</p>
            ) : (
              <div className="split-grid">
                <div className="cluster-left">
                  <RadiusClusterMap masterTicket={masterDetail || clusterRanked[0]} />
                  <div className="cluster-list">
                    {clusterRanked.map((tk) => (
                      <button
                        key={tk.id}
                        type="button"
                        className={`cluster-item ${selectedMasterId === tk.id ? "is-active" : ""}`}
                        onClick={() => setSelectedMasterId(tk.id)}
                      >
                        <div className="row-between">
                          <strong>
                            #{tk.id} {t.categories[tk.category] || tk.category}
                          </strong>
                          <span className="badge badge-neutral">
                            {tk.report_count ?? 1} {to.reports}
                          </span>
                        </div>
                        <span className="muted">{tk.title}</span>
                      </button>
                    ))}
                  </div>
                </div>
                <div className="cluster-detail">
                  {loadingMaster ? (
                    <p className="muted">{t.loadingScreen}</p>
                  ) : masterDetail ? (
                    <>
                      <div className="row-between wrap-row">
                        <h4 className="section-heading">
                          Master Issue #{masterDetail.id} ({masterDetail.report_count ?? 1} Reports)
                        </h4>
                        <span className="badge badge-status-resolved">
                          {masterDetail.danger ? "≤ 20 m radius" : "≤ 50 m radius"}
                        </span>
                      </div>
                      {masterDetail.primary_photo_url && (
                        <img
                          src={resolveAssetUrl(masterDetail.primary_photo_url)}
                          alt=""
                          className="review-photo"
                          loading="lazy"
                        />
                      )}
                      <p className="muted">{masterDetail.ai_reason}</p>
                      <div className="linked-reports-list">
                        {(masterDetail.reports || []).map((rep, i) => (
                          <div key={rep.id || i} className="linked-report-row">
                            <div>
                              <strong>Report #{rep.id}</strong>{" "}
                              <span className="muted">
                                ({rep.dedupe_decision}
                                {rep.dedupe_distance_m != null
                                  ? ` · ${Math.round(rep.dedupe_distance_m)} m`
                                  : ""}
                                {rep.dedupe_similarity != null
                                  ? ` · ${Math.round(rep.dedupe_similarity * 100)}% sim`
                                  : ""}
                                )
                              </span>
                            </div>
                            <p className="muted">{rep.note_en || rep.note}</p>
                          </div>
                        ))}
                      </div>
                    </>
                  ) : null}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Analytics matching Image 6 & 7 */}
        {section === "analytics" && (
          <div className="analytics-grid">
            <div className="card">
              <h3 className="section-heading">{to.analyticsTitle}</h3>
              <p className="muted">{to.analyticsSubtitle}</p>
              <dl className="result-metrics">
                <div className="metric">
                  <dt>{to.dupReduction}</dt>
                  <dd>{analytics.duplicateReductionPct}%</dd>
                </div>
                <div className="metric">
                  <dt>{to.slaCompliance}</dt>
                  <dd>{analytics.slaCompliancePct}%</dd>
                </div>
              </dl>
            </div>

            <div className="card">
              <h3 className="section-heading">{to.byCategory}</h3>
              <CategoryDonut
                categoryCounts={analytics.categoryCounts}
                total={analytics.totalTickets}
                labels={t.categories}
              />
            </div>

            <div className="card">
              <h3 className="section-heading">SLA Overview (Active Issues)</h3>
              <div className="bar-chart">
                {[
                  { label: "Within SLA", count: slaBuckets.withinSla, color: "#22C55E" },
                  { label: "2 - 6 Hours", count: slaBuckets.twoToSixH, color: "#F97316" },
                  { label: "< 2 Hours", count: slaBuckets.underTwoH, color: "#EAB308" },
                  { label: "Overdue", count: slaBuckets.overdue, color: "#EF4444" },
                ].map((row) => {
                  const pct =
                    slaBuckets.totalActive > 0
                      ? Math.round((row.count / slaBuckets.totalActive) * 100)
                      : 0;
                  return (
                    <div key={row.label} className="bar-row">
                      <span className="bar-label">{row.label}</span>
                      <div className="bar-track">
                        <div className="bar-fill" style={{ width: `${pct}%`, background: row.color }} />
                      </div>
                      <strong className="bar-count">{row.count}</strong>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="card">
              <h3 className="section-heading">{to.bySeverity} &amp; Wards</h3>
              <div className="bar-chart">
                {[5, 4, 3, 2, 1].map((sev) => {
                  const count = analytics.severityCounts[sev] || 0;
                  const pct =
                    analytics.totalTickets > 0
                      ? Math.round((count / analytics.totalTickets) * 100)
                      : 0;
                  return (
                    <div key={sev} className="bar-row">
                      <span className="bar-label">
                        {t.report.severityPrefix} {sev}
                      </span>
                      <div className="bar-track">
                        <div
                          className="bar-fill"
                          style={{
                            width: `${pct}%`,
                            background: getSeverityColor(sev, "open"),
                          }}
                        />
                      </div>
                      <strong className="bar-count">{count}</strong>
                    </div>
                  );
                })}
              </div>
              {wardBars.length > 0 && (
                <div className="ward-chips">
                  {wardBars.map((w) => (
                    <span key={w.ward} className="badge badge-neutral">
                      {w.ward}: {w.count}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
