import { useEffect, useRef, useState } from "react";
import { Map as MLMap, GeoJSONSource, Popup } from "maplibre-gl";
import "./styles/ocean.css";

// ── Tile / source URLs ────────────────────────────────────────────────────────

/** Returns a recent date string (2 days ago) — GIBS tiles lag ~24–48 h. */
function recentDate(): string {
  const d = new Date();
  d.setDate(d.getDate() - 2);
  return d.toISOString().split("T")[0];
}

const SST_TILE_URL =
  `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/` +
  `GHRSST_L4_MUR_Sea_Surface_Temperature/default/${recentDate()}/` +
  `GoogleMapsCompatible_Level7/{z}/{y}/{x}.jpg`;

// NOAA CoralTemp DHW via ERDDAP WMS (bbox tile pattern)
const DHW_TILE_URL =
  "https://coastwatch.pfeg.noaa.gov/erddap/wms/NOAA_DHW/request?" +
  "service=WMS&version=1.1.1&request=GetMap" +
  "&bbox={bbox-epsg-3857}&srs=EPSG:3857&width=256&height=256" +
  "&layers=NOAA_DHW%3ACRW_DHW&styles=&format=image%2Fpng&transparent=true";

const PROXY_HTTP = import.meta.env.VITE_PROXY_HTTP ?? "http://localhost:8787";

// ── Types ─────────────────────────────────────────────────────────────────────

interface AqualinkSite {
  id: number;
  name: string;
  latitude: number;
  longitude: number;
  depth?: number | null;
  maxMonthlyMean?: number | null;
  temperatureThreshold?: number | null;
}

interface Props {
  map: MLMap;
}

// ── Constants ─────────────────────────────────────────────────────────────────

const SRC = { sst: "noaa-sst", dhw: "noaa-dhw", sites: "aqualink-sites" } as const;
const LYR = {
  sst: "noaa-sst-layer",
  dhw: "noaa-dhw-layer",
  sites: "aqualink-sites-layer",
} as const;

const DHW_LEGEND = [
  { color: "#c8c8c8", label: "No Stress (0 °C-weeks)" },
  { color: "#fce883", label: "Watch (1–2)" },
  { color: "#f5a623", label: "Warning (2–4)" },
  { color: "#e05c00", label: "Alert Level 1 (4–8)" },
  { color: "#9b0000", label: "Alert Level 2 (>8)" },
];

// ── Fetch Aqualink sites ──────────────────────────────────────────────────────

async function fetchAqualinkSites(): Promise<AqualinkSite[]> {
  // Try direct Aqualink API first; fall back to proxy if CORS blocks.
  const urls = [
    "https://api.aqualink.org/api/v1/sites?limit=500",
    `${PROXY_HTTP}/aqualink-sites`,
  ];
  for (const url of urls) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) continue;
      const data = await res.json();
      // API returns { data: [...] } or plain array
      return Array.isArray(data) ? data : (data.data ?? []);
    } catch {
      /* try next */
    }
  }
  return [];
}

// ── Component ─────────────────────────────────────────────────────────────────

export default function OceanHealth({ map }: Props) {
  const [open, setOpen] = useState(true);
  const [sstOn, setSstOn] = useState(false);
  const [dhwOn, setDhwOn] = useState(false);
  const [sitesOn, setSitesOn] = useState(false);
  const [status, setStatus] = useState("");
  const sitesLoaded = useRef(false);
  const popupRef = useRef<Popup | null>(null);

  // ── Add sources + layers once on mount ──────────────────────────────────────
  useEffect(() => {
    // SST raster source + layer
    map.addSource(SRC.sst, {
      type: "raster",
      tiles: [SST_TILE_URL],
      tileSize: 256,
      attribution: "SST © NASA GIBS / JPL MUR",
    });
    map.addLayer(
      {
        id: LYR.sst,
        type: "raster",
        source: SRC.sst,
        paint: { "raster-opacity": 0.75 },
        layout: { visibility: "none" },
      },
      "vessels", // always below vessels
    );

    // DHW raster source + layer
    map.addSource(SRC.dhw, {
      type: "raster",
      tiles: [DHW_TILE_URL],
      tileSize: 256,
      attribution: "DHW © NOAA CoralTemp / ERDDAP",
    });
    map.addLayer(
      {
        id: LYR.dhw,
        type: "raster",
        source: SRC.dhw,
        paint: { "raster-opacity": 0.7 },
        layout: { visibility: "none" },
      },
      "vessels",
    );

    // Aqualink sites GeoJSON source + layer (empty until first toggle-on)
    map.addSource(SRC.sites, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
    map.addLayer(
      {
        id: LYR.sites,
        type: "circle",
        source: SRC.sites,
        paint: {
          "circle-radius": 6,
          "circle-color": "#22d3ee",
          "circle-stroke-width": 1.5,
          "circle-stroke-color": "#fff",
          "circle-opacity": 0.85,
        },
        layout: { visibility: "none" },
      },
      "vessels",
    );

    // Aqualink site click → popup
    map.on("click", LYR.sites, (e) => {
      const f = e.features?.[0];
      if (!f) return;
      const p = f.properties as Record<string, unknown>;
      const [lon, lat] = (f.geometry as GeoJSON.Point).coordinates;
      popupRef.current?.remove();
      popupRef.current = new Popup({ offset: 10 })
        .setLngLat([lon, lat])
        .setHTML(
          `<div style="font:12px/1.5 system-ui;min-width:190px;color:#1e293b">
            <div style="font-weight:700;margin-bottom:5px;font-size:13px">${p.name ?? "Aqualink Site"}</div>
            <div>Depth: ${p.depth != null ? `${p.depth} m` : "—"}</div>
            <div>SST threshold: ${p.temperatureThreshold != null ? `${p.temperatureThreshold} °C` : "—"}</div>
            <div>Max monthly mean: ${p.maxMonthlyMean != null ? `${p.maxMonthlyMean} °C` : "—"}</div>
            <div style="margin-top:6px">
              <a href="https://aqualink.org/sites/${p.id}" target="_blank"
                 rel="noopener" style="color:#0284c7;font-weight:600">
                Open dashboard ↗
              </a>
            </div>
          </div>`,
        )
        .addTo(map);
    });

    map.on("mouseenter", LYR.sites, () => {
      map.getCanvas().style.cursor = "pointer";
    });
    map.on("mouseleave", LYR.sites, () => {
      map.getCanvas().style.cursor = "";
    });

    return () => {
      // Cleanup on unmount (map may already be removed)
      try {
        popupRef.current?.remove();
        [LYR.sst, LYR.dhw, LYR.sites].forEach((id) => {
          if (map.getLayer(id)) map.removeLayer(id);
        });
        [SRC.sst, SRC.dhw, SRC.sites].forEach((id) => {
          if (map.getSource(id)) map.removeSource(id);
        });
      } catch { /* ignore if map already destroyed */ }
    };
  }, [map]);

  // ── Toggle handlers ──────────────────────────────────────────────────────────

  function toggleSst(on: boolean) {
    setSstOn(on);
    map.setLayoutProperty(LYR.sst, "visibility", on ? "visible" : "none");
  }

  function toggleDhw(on: boolean) {
    setDhwOn(on);
    map.setLayoutProperty(LYR.dhw, "visibility", on ? "visible" : "none");
  }

  async function toggleSites(on: boolean) {
    setSitesOn(on);
    map.setLayoutProperty(LYR.sites, "visibility", on ? "visible" : "none");

    if (on && !sitesLoaded.current) {
      setStatus("Aqualink: loading…");
      const sites = await fetchAqualinkSites();
      const fc: GeoJSON.FeatureCollection = {
        type: "FeatureCollection",
        features: sites
          .filter((s) => s.latitude && s.longitude)
          .map((s) => ({
            type: "Feature",
            geometry: { type: "Point", coordinates: [s.longitude, s.latitude] },
            properties: {
              id: s.id,
              name: s.name,
              depth: s.depth ?? null,
              maxMonthlyMean: s.maxMonthlyMean ?? null,
              temperatureThreshold: s.temperatureThreshold ?? null,
            },
          })),
      };
      (map.getSource(SRC.sites) as GeoJSONSource).setData(fc);
      sitesLoaded.current = true;
      setStatus(
        sites.length
          ? `Aqualink: ${sites.length} sites loaded`
          : "Aqualink: no sites returned",
      );
    } else if (!on) {
      setStatus("");
    }
  }

  // ── Render ───────────────────────────────────────────────────────────────────

  return (
    <div className="oh-panel">
      <div className="oh-header" onClick={() => setOpen((o) => !o)}>
        <h3>🌊 Ocean Health</h3>
        <button className="oh-toggle-btn">{open ? "▾" : "▸"}</button>
      </div>

      {open && (
        <div className="oh-body">
          {/* SST row */}
          <label className="oh-row">
            <input
              type="checkbox"
              checked={sstOn}
              onChange={(e) => toggleSst(e.target.checked)}
            />
            <span className="oh-swatch" style={{ background: "linear-gradient(to right,#0000ff,#ff6600)" }} />
            <span className="oh-label">Sea Surface Temp (SST)</span>
          </label>

          {/* DHW row */}
          <label className="oh-row">
            <input
              type="checkbox"
              checked={dhwOn}
              onChange={(e) => toggleDhw(e.target.checked)}
            />
            <span className="oh-swatch" style={{ background: "#e05c00" }} />
            <span className="oh-label">Heat Stress (DHW)</span>
          </label>

          {/* Aqualink sites row */}
          <label className="oh-row">
            <input
              type="checkbox"
              checked={sitesOn}
              onChange={(e) => toggleSites(e.target.checked)}
            />
            <span className="oh-swatch" style={{ background: "#22d3ee", borderRadius: "50%" }} />
            <span className="oh-label">Aqualink Reef Sites</span>
          </label>

          {/* SST legend */}
          {sstOn && (
            <>
              <hr className="oh-divider" />
              <div className="oh-legend-title">SST (°C)</div>
              <div className="oh-sst-bar" />
              <div className="oh-sst-labels">
                {[18, 22, 26, 30, 34].map((v) => (
                  <span key={v}>{v}</span>
                ))}
              </div>
              <div style={{ fontSize: 9, color: "#4a7a94", marginTop: 3 }}>
                Source: NASA GIBS / JPL MUR
              </div>
            </>
          )}

          {/* DHW legend */}
          {dhwOn && (
            <>
              <hr className="oh-divider" />
              <div className="oh-legend-title">DHW Bleaching Risk</div>
              <div className="oh-dhw-chips">
                {DHW_LEGEND.map(({ color, label }) => (
                  <div className="oh-dhw-chip" key={label}>
                    <div className="oh-dhw-dot" style={{ background: color }} />
                    <span>{label}</span>
                  </div>
                ))}
              </div>
              <div style={{ fontSize: 9, color: "#4a7a94", marginTop: 4 }}>
                Source: NOAA CoralTemp / ERDDAP
              </div>
            </>
          )}

          {/* Status */}
          {status && <div className="oh-status">{status}</div>}
        </div>
      )}
    </div>
  );
}
