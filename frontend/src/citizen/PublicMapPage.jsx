import React, { useCallback, useEffect, useRef, useState } from "react";
import L from "leaflet";
import { ApiError, fetchTickets } from "../shared/api";
import { getText } from "../shared/i18n/index.js";
import { useVisibilityPolling } from "../shared/useVisibilityPolling";
import { getMarkerVisual } from "./mapUtils";
import TicketDrawer from "./TicketDrawer";

const DEFAULT_CENTER = [12.9716, 77.5946];

/**
 * C5 + C6: Lazy-loaded Public Map (Leaflet + OpenStreetMap) with severity-coloured markers,
 * report_count badge, pulsing red halo on danger markers, 15s visibility polling,
 * and a read-only TicketDrawer on tap.
 */
export default function PublicMapPage({ lang = "en", onOpenReport }) {
  const t = getText(lang);
  const tc = t.citizen;

  const [tickets, setTickets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selectedTicket, setSelectedTicket] = useState(null);

  const mapContainerRef = useRef(null);
  const mapInstanceRef = useRef(null);
  const markersLayerRef = useRef(null);
  const hasFittedBoundsRef = useRef(false);

  const loadTickets = useCallback(
    async ({ initial = false } = {}) => {
      if (initial) setLoading(true);
      setError("");
      try {
        const rows = await fetchTickets();
        setTickets(rows);
      } catch (err) {
        if (err instanceof ApiError) {
          if (err.code === "OFFLINE") setError(t.errors.offline);
          else if (err.code === "RATE_LIMIT" || err.code === "TIMEOUT") {
            setError(t.errors.rateLimitOrTimeout);
          } else {
            setError(err.message || t.errors.offline);
          }
        } else {
          setError(t.errors.offline);
        }
      } finally {
        if (initial) setLoading(false);
      }
    },
    [t.errors.offline, t.errors.rateLimitOrTimeout]
  );

  useEffect(() => {
    loadTickets({ initial: true });
  }, [loadTickets]);

  // Poll every 15s ONLY while the tab is visible.
  useVisibilityPolling(() => loadTickets({ initial: false }), 15000, true);

  // Initialize Leaflet map once.
  useEffect(() => {
    if (!mapContainerRef.current || mapInstanceRef.current) return undefined;

    const map = L.map(mapContainerRef.current, {
      center: DEFAULT_CENTER,
      zoom: 13,
      zoomControl: true,
    });
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
      maxZoom: 19,
    }).addTo(map);

    const layer = L.layerGroup().addTo(map);
    mapInstanceRef.current = map;
    markersLayerRef.current = layer;

    return () => {
      map.remove();
      mapInstanceRef.current = null;
      markersLayerRef.current = null;
    };
  }, []);

  // Re-render markers whenever tickets change.
  useEffect(() => {
    const map = mapInstanceRef.current;
    const layer = markersLayerRef.current;
    if (!map || !layer) return;

    layer.clearLayers();
    const coords = [];

    for (const ticket of tickets) {
      const lat = Number(ticket?.lat);
      const lng = Number(ticket?.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
      coords.push([lat, lng]);

      const { color, isDanger, reportCount } = getMarkerVisual(ticket);
      const html = `
        <div class="map-marker-wrap ${isDanger ? "is-danger" : ""}" style="--marker-color:${color}">
          ${isDanger ? '<span class="map-marker-halo" aria-hidden="true"></span>' : ""}
          <span class="map-marker-dot"></span>
          <span class="map-marker-count">${reportCount}</span>
        </div>
      `;
      const icon = L.divIcon({
        html,
        className: "civic-div-icon",
        iconSize: [38, 38],
        iconAnchor: [19, 19],
      });

      const marker = L.marker([lat, lng], { icon });
      marker.on("click", () => setSelectedTicket(ticket));
      marker.addTo(layer);
    }

    if (coords.length > 0 && !hasFittedBoundsRef.current) {
      hasFittedBoundsRef.current = true;
      map.fitBounds(coords, { padding: [36, 36], maxZoom: 15 });
    }
  }, [tickets]);

  return (
    <div className="public-map-page">
      <section className="card">
        <h2 className="citizen-heading">{tc.mapHeading}</h2>
        <p className="muted" style={{ margin: "4px 0 10px", fontSize: "0.86rem" }}>
          {tc.mapSubtitle}
        </p>

        <div className="row-wrap map-legend">
          <span className="chip chip-danger">{tc.legendDanger}</span>
          <span className="chip chip-amber">{tc.legendMed}</span>
          <span className="chip chip-teal">{tc.legendLow}</span>
        </div>

        {error && (
          <div className="alert alert-danger row-between" role="alert" style={{ marginTop: "10px" }}>
            <span>{error}</span>
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => loadTickets({ initial: true })}
            >
              {t.common.retry}
            </button>
          </div>
        )}

        {loading && tickets.length === 0 ? (
          <div className="skeleton-block map-skeleton" aria-label={t.common.loading} />
        ) : null}

        <div
          ref={mapContainerRef}
          className="leaflet-canvas"
          aria-label={tc.mapCanvasLabel}
        />

        {!loading && tickets.length === 0 && !error && (
          <div className="map-empty-showcase">
            <img
              src="/images/civic-resolved-road.jpg"
              alt={tc.resolvedShowcaseAlt}
              width={960}
              height={720}
              loading="lazy"
              decoding="async"
              className="map-empty-img"
            />
            <div className="map-empty-body">
              <p className="map-empty-title">{tc.emptyMap}</p>
              <p className="muted" style={{ margin: "0 0 10px", fontSize: "0.86rem" }}>
                {tc.emptyMapHint}
              </p>
              <button
                type="button"
                className="btn btn-teal"
                onClick={() => (onOpenReport ? onOpenReport() : (window.location.href = "/"))}
              >
                {tc.openReportCta}
              </button>
            </div>
          </div>
        )}
      </section>

      {selectedTicket && (
        <TicketDrawer
          ticketSummary={selectedTicket}
          lang={lang}
          onClose={() => setSelectedTicket(null)}
        />
      )}
    </div>
  );
}
