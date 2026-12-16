import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import { fetchTickets, getSeverityColor } from "../api";
import { getText } from "../i18n";
import TicketDrawer from "./TicketDrawer";

const DEFAULT_CENTER = [12.9716, 77.5946];
const DEFAULT_ZOOM = 13;

function createTicketDivIcon(ticket) {
  const color = getSeverityColor(ticket.severity, ticket.status);
  const isPulsingDanger = Boolean(ticket.danger) && ticket.status !== "resolved";
  const count = Number.isFinite(Number(ticket.report_count)) ? Number(ticket.report_count) : 1;

  return L.divIcon({
    className: "civic-marker-wrapper",
    iconSize: [34, 34],
    iconAnchor: [17, 17],
    html: `
      <div class="civic-marker ${isPulsingDanger ? "is-danger" : ""}" style="--marker-color: ${color}">
        <span class="civic-marker-core"></span>
        <span class="civic-marker-badge">${count}</span>
      </div>
    `,
  });
}

/**
 * Screen 2: Public Map using Leaflet + OpenStreetMap tiles.
 */
export default function PublicMap({
  lang = "en",
  refreshSignal = 0,
  onTicketsLoaded,
  onRunDemo,
}) {
  const t = getText(lang);
  const tm = t.map;

  const mapContainerRef = useRef(null);
  const mapInstanceRef = useRef(null);
  const markersLayerRef = useRef(null);
  const hasFitBoundsRef = useRef(false);

  const [tickets, setTickets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("all");
  const [selectedTicket, setSelectedTicket] = useState(null);

  const loadTickets = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await fetchTickets();
      setTickets(data);
      if (onTicketsLoaded) onTicketsLoaded(data);
    } catch (err) {
      setError(err.message || "Could not load civic issue tickets.");
    } finally {
      setLoading(false);
    }
  }, [onTicketsLoaded]);

  useEffect(() => {
    hasFitBoundsRef.current = false;
    loadTickets();
  }, [loadTickets, refreshSignal]);

  useEffect(() => {
    if (!mapContainerRef.current || mapInstanceRef.current) return undefined;

    const map = L.map(mapContainerRef.current, {
      center: DEFAULT_CENTER,
      zoom: DEFAULT_ZOOM,
      zoomControl: true,
    });

    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
      maxZoom: 19,
    }).addTo(map);

    const markersLayer = L.layerGroup().addTo(map);
    mapInstanceRef.current = map;
    markersLayerRef.current = markersLayer;

    setTimeout(() => map.invalidateSize(), 0);

    return () => {
      map.remove();
      mapInstanceRef.current = null;
      markersLayerRef.current = null;
      hasFitBoundsRef.current = false;
    };
  }, []);

  const visibleTickets = useMemo(() => {
    if (filter === "danger") {
      return tickets.filter((tk) => Boolean(tk.danger) && tk.status !== "resolved");
    }
    if (filter === "open") {
      return tickets.filter((tk) => tk.status !== "resolved" && tk.status !== "rejected");
    }
    return tickets;
  }, [tickets, filter]);

  useEffect(() => {
    const map = mapInstanceRef.current;
    const layer = markersLayerRef.current;
    if (!map || !layer) return;

    layer.clearLayers();
    const bounds = [];

    for (const ticket of visibleTickets) {
      const lat = Number(ticket.lat);
      const lng = Number(ticket.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

      const marker = L.marker([lat, lng], {
        icon: createTicketDivIcon(ticket),
        title: ticket.title || `${tm.ticketLabel} #${ticket.id}`,
      });
      marker.on("click", () => setSelectedTicket(ticket));
      marker.addTo(layer);
      bounds.push([lat, lng]);
    }

    if (bounds.length > 0 && !hasFitBoundsRef.current) {
      map.fitBounds(bounds, { padding: [40, 40], maxZoom: 15 });
      hasFitBoundsRef.current = true;
    }
  }, [visibleTickets, tm.ticketLabel]);

  const dangerCount = useMemo(
    () => tickets.filter((tk) => Boolean(tk.danger) && tk.status !== "resolved").length,
    [tickets]
  );

  return (
    <section className="map-screen">
      <div className="card map-toolbar">
        <div className="row-between wrap-row">
          <div className="filter-pills" role="group" aria-label="Map filters">
            <button
              type="button"
              className={`pill-btn ${filter === "all" ? "is-active" : ""}`}
              onClick={() => setFilter("all")}
            >
              {tm.filterAll} ({tickets.length})
            </button>
            <button
              type="button"
              className={`pill-btn ${filter === "danger" ? "is-active-danger" : ""}`}
              onClick={() => setFilter("danger")}
            >
              {tm.filterDanger} ({dangerCount})
            </button>
            <button
              type="button"
              className={`pill-btn ${filter === "open" ? "is-active" : ""}`}
              onClick={() => setFilter("open")}
            >
              {tm.filterActive}
            </button>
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

        <div className="map-legend" aria-label="Severity legend">
          <span>
            <i className="dot" style={{ background: "#dc2626" }} /> {tm.legendSev5}
          </span>
          <span>
            <i className="dot" style={{ background: "#ea580c" }} /> {tm.legendSev4}
          </span>
          <span>
            <i className="dot" style={{ background: "#d97706" }} /> {tm.legendSev3}
          </span>
          <span>
            <i className="dot" style={{ background: "#2563eb" }} /> {tm.legendSev2}
          </span>
          <span>
            <i className="dot" style={{ background: "#0d9488" }} /> {tm.legendSev1}
          </span>
          <span>
            <i className="dot" style={{ background: "#16a34a" }} /> {tm.legendResolved}
          </span>
        </div>
      </div>

      {error && (
        <div className="card error-state" role="alert">
          <p className="alert alert-error">{error}</p>
          <button type="button" className="btn btn-outline btn-compact" onClick={loadTickets}>
            {t.retry}
          </button>
        </div>
      )}

      <div className="card map-frame">
        <div ref={mapContainerRef} className="leaflet-canvas" aria-label="Public civic issues map" />
        {!loading && visibleTickets.length === 0 && !error && (
          <div className="map-empty-overlay">
            <p className="empty-title">{tm.emptyTitle}</p>
            <p className="muted">{tm.emptyHint}</p>
            {onRunDemo && (
              <button type="button" className="btn btn-demo btn-compact" onClick={onRunDemo}>
                {t.runDemo}
              </button>
            )}
          </div>
        )}
      </div>

      <TicketDrawer lang={lang} ticket={selectedTicket} onClose={() => setSelectedTicket(null)} />
    </section>
  );
}
