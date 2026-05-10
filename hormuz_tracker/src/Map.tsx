import { useEffect, useRef, useState } from "react";
import maplibregl, { Map as MLMap, Popup } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import OceanHealth from "./OceanHealth";
import "./styles/ocean.css";

/**
 * Live vessel map for the Strait of Hormuz.
 *
 * Initial load strategy: on mount we fetch GET /vessels (cached last-known
 * positions from the proxy). The map renders that snapshot immediately so it
 * is never empty. Then we open the WebSocket; the server's first message is
 * also a `snapshot` (in case GET was skipped), followed by `update` messages
 * for every PositionReport / ShipStaticData.
 */

type Vessel = {
  mmsi: number;
  name?: string;
  lat: number;
  lon: number;
  sog?: number;
  cog?: number;
  heading?: number;
  destination?: string;
  callSign?: string;
  imo?: number;
  updatedAt: number;
};

const PROXY_HTTP = import.meta.env.VITE_PROXY_HTTP ?? "http://localhost:8787";
const PROXY_WS = import.meta.env.VITE_PROXY_WS ?? "ws://localhost:8787/ws";

const HORMUZ_CENTER: [number, number] = [55.5, 26.5];

function toFeature(v: Vessel): GeoJSON.Feature<GeoJSON.Point> {
  return {
    type: "Feature",
    geometry: { type: "Point", coordinates: [v.lon, v.lat] },
    properties: {
      mmsi: v.mmsi,
      name: v.name ?? `MMSI ${v.mmsi}`,
      sog: v.sog ?? null,
      cog: v.cog ?? null,
      heading: v.heading ?? v.cog ?? 0,
      destination: v.destination ?? "",
      callSign: v.callSign ?? "",
      imo: v.imo ?? "",
    },
  };
}

export default function Map() {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MLMap | null>(null);
  const vesselsRef = useRef<globalThis.Map<number, Vessel>>(new globalThis.Map());
  const [status, setStatus] = useState("connecting…");
  const [count, setCount] = useState(0);
  const [mapReady, setMapReady] = useState(false);

  // Push vessels Map → GeoJSON source
  function refreshSource() {
    const map = mapRef.current;
    if (!map || !map.getSource("vessels")) return;
    const fc: GeoJSON.FeatureCollection = {
      type: "FeatureCollection",
      features: [...vesselsRef.current.values()]
        .filter((v) => v.lat && v.lon)
        .map(toFeature),
    };
    (map.getSource("vessels") as maplibregl.GeoJSONSource).setData(fc);
    setCount(fc.features.length);
  }

  function ingest(vs: Vessel[]) {
    for (const v of vs) vesselsRef.current.set(v.mmsi, v);
    refreshSource();
  }

  useEffect(() => {
    if (!containerRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      // Free demo style — swap for your own MapTiler/Stadia URL in prod
      style: "https://demotiles.maplibre.org/style.json",
      center: HORMUZ_CENTER,
      zoom: 7,
    });
    mapRef.current = map;
    map.addControl(new maplibregl.NavigationControl(), "top-right");

    map.on("load", async () => {
      // Triangle "ship" icon, oriented north — rotated by `heading` per feature
      const size = 24;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#0ea5e9";
      ctx.strokeStyle = "#0c4a6e";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(size / 2, 2);
      ctx.lineTo(size - 3, size - 3);
      ctx.lineTo(size / 2, size * 0.7);
      ctx.lineTo(3, size - 3);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      const img = await createImageBitmap(canvas);
      map.addImage("ship", img as unknown as ImageBitmap);

      map.addSource("vessels", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer({
        id: "vessels",
        type: "symbol",
        source: "vessels",
        layout: {
          "icon-image": "ship",
          "icon-rotate": ["coalesce", ["get", "heading"], 0],
          "icon-rotation-alignment": "map",
          "icon-allow-overlap": true,
          "icon-size": 0.9,
        },
      });

      map.on("click", "vessels", (e) => {
        const f = e.features?.[0];
        if (!f) return;
        const p = f.properties as Record<string, unknown>;
        const [lon, lat] = (f.geometry as GeoJSON.Point).coordinates;
        new Popup({ offset: 12 })
          .setLngLat([lon, lat])
          .setHTML(
            `<div style="font:13px/1.4 system-ui;min-width:200px">
               <div style="font-weight:600;margin-bottom:4px">${p.name}</div>
               <div>MMSI: ${p.mmsi}</div>
               ${p.imo ? `<div>IMO: ${p.imo}</div>` : ""}
               ${p.callSign ? `<div>Call sign: ${p.callSign}</div>` : ""}
               <div>Speed: ${p.sog ?? "—"} kn</div>
               <div>Course: ${p.cog ?? "—"}°</div>
               ${p.destination ? `<div>Dest: ${p.destination}</div>` : ""}
             </div>`,
          )
          .addTo(map);
      });
      map.on("mouseenter", "vessels", () => (map.getCanvas().style.cursor = "pointer"));
      map.on("mouseleave", "vessels", () => (map.getCanvas().style.cursor = ""));

      // 1) Initial snapshot via HTTP so the map paints with vessels right away
      try {
        const res = await fetch(`${PROXY_HTTP}/vessels`);
        const json = (await res.json()) as { vessels: Vessel[] };
        ingest(json.vessels);
        setStatus(`snapshot loaded (${json.vessels.length})`);
      } catch (e) {
        setStatus("snapshot failed, waiting for live feed");
      }

      // Signal that the map + vessels layer are fully set up
      setMapReady(true);

      // 2) Open WS for live updates
      const ws = new WebSocket(PROXY_WS);
      ws.onopen = () => setStatus("live");
      ws.onclose = () => setStatus("disconnected");
      ws.onerror = () => setStatus("error");
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data) as { type: string; vessels: Vessel[] };
          if (msg.vessels?.length) ingest(msg.vessels);
        } catch {
          /* ignore */
        }
      };
    });

    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  return (
    <div style={{ position: "relative", width: "100%", height: "100vh" }}>
      <div ref={containerRef} style={{ position: "absolute", inset: 0 }} />
      {mapReady && mapRef.current && <OceanHealth map={mapRef.current} />}
      <div
        style={{
          position: "absolute",
          top: 12,
          left: 12,
          zIndex: 1,
          padding: "8px 12px",
          background: "rgba(15,23,42,.85)",
          color: "#e2e8f0",
          font: "13px/1.3 system-ui",
          borderRadius: 6,
        }}
      >
        <div style={{ fontWeight: 600 }}>Hormuz AIS</div>
        <div>Status: {status}</div>
        <div>Vessels: {count}</div>
      </div>
    </div>
  );
}
