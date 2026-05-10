/**
 * AISStream → browser proxy for the Strait of Hormuz.
 *
 * - Holds a single upstream WebSocket to wss://stream.aisstream.io/v0/stream
 * - Keeps a Map<MMSI, vessel> of last-known positions (cache for new clients)
 * - Filters anomalous data (speed > 50 kn, missing coords)
 * - Exposes:
 *     GET  /vessels       → JSON snapshot of cached vessels (initial load)
 *     WS   /ws            → live feed of {type:'snapshot'|'update', vessels:[…]}
 *
 * Run:   AISSTREAM_KEY=xxxxx bun server.ts
 *        (or: npx tsx server.ts)
 */
import { WebSocket, WebSocketServer } from "ws";
import http from "http";

const PORT = Number(process.env.PORT ?? 8787);
const KEY =
  process.env.AISSTREAM_KEY ??
  "68696ecc77f89d5d4b0388757edd5d7e68fde73b"; // dev fallback — replace in prod

// Strait of Hormuz bounding box [[lat,lon],[lat,lon]]
const BBOX: [[number, number], [number, number]] = [
  [25.0, 54.0],
  [28.0, 57.0],
];

type Vessel = {
  mmsi: number;
  name?: string;
  lat: number;
  lon: number;
  sog?: number; // speed over ground (knots)
  cog?: number; // course over ground (deg)
  heading?: number;
  shipType?: number;
  destination?: string;
  callSign?: string;
  imo?: number;
  updatedAt: number; // epoch ms
};

const cache = new Map<number, Vessel>();
const STALE_MS = 30 * 60 * 1000; // drop vessels not seen in 30 min

// ── Aqualink sites cache (10-min TTL) ───────────────────────────────────────
let aqualinkCache: { data: unknown; fetchedAt: number } | null = null;
const AQUALINK_TTL = 10 * 60 * 1000;

async function getAqualinkSites(): Promise<unknown> {
  if (aqualinkCache && Date.now() - aqualinkCache.fetchedAt < AQUALINK_TTL) {
    return aqualinkCache.data;
  }
  const res = await fetch("https://api.aqualink.org/api/v1/sites?limit=500");
  const data = await res.json();
  aqualinkCache = { data, fetchedAt: Date.now() };
  return data;
}

// Demo vessels — realistic Hormuz tanker/cargo positions
// These are replaced the moment a live update arrives for that MMSI
const DEMO_VESSELS: Vessel[] = [
  { mmsi: 999000001, name: "GULF PIONEER",   lat: 26.58, lon: 56.25, sog: 12.4, cog: 285, heading: 284, destination: "FUJAIRAH",     updatedAt: Date.now() },
  { mmsi: 999000002, name: "AL ZUBARA",       lat: 26.72, lon: 55.90, sog:  8.1, cog: 310, heading: 308, destination: "KHOR FAKKAN",  updatedAt: Date.now() },
  { mmsi: 999000003, name: "HORMUZ STAR",     lat: 26.45, lon: 56.55, sog: 14.2, cog: 260, heading: 259, destination: "RUWAIS",       updatedAt: Date.now() },
  { mmsi: 999000004, name: "BANDAR SHAHID",   lat: 27.10, lon: 55.60, sog:  6.3, cog: 180, heading: 181, destination: "BANDAR ABBAS", updatedAt: Date.now() },
  { mmsi: 999000005, name: "QESHM TRADER",    lat: 26.95, lon: 56.00, sog: 10.8, cog:  95, heading:  96, destination: "MUSCAT",       updatedAt: Date.now() },
  { mmsi: 999000006, name: "OMAN GLORY",      lat: 26.30, lon: 56.80, sog: 13.5, cog: 270, heading: 268, destination: "DAS ISLAND",   updatedAt: Date.now() },
  { mmsi: 999000007, name: "PERSIAN VOYAGER", lat: 27.35, lon: 55.20, sog:  4.0, cog: 220, heading: 222, destination: "LARAK ANCH",   updatedAt: Date.now() },
  { mmsi: 999000008, name: "STRAIT EAGLE",    lat: 26.62, lon: 56.42, sog: 11.9, cog: 278, heading: 277, destination: "UMM AL QUWAIN",updatedAt: Date.now() },
];
DEMO_VESSELS.forEach(v => cache.set(v.mmsi, v));

// ---------- HTTP + WS server ----------
const httpServer = http.createServer(async (req, res) => {
  // CORS for local dev
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.url === "/vessels") {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ vessels: [...cache.values()] }));
    return;
  }
  if (req.url === "/health") {
    res.end(`ok cached=${cache.size}`);
    return;
  }
  if (req.url === "/aqualink-sites") {
    res.setHeader("Content-Type", "application/json");
    try {
      const data = await getAqualinkSites();
      res.end(JSON.stringify(data));
    } catch (e) {
      res.statusCode = 502;
      res.end(JSON.stringify({ error: "Failed to fetch Aqualink sites" }));
    }
    return;
  }
  res.statusCode = 404;
  res.end("not found");
});

const wss = new WebSocketServer({ server: httpServer, path: "/ws" });

wss.on("connection", (client) => {
  // Replay cached snapshot so the map isn't empty
  client.send(
    JSON.stringify({ type: "snapshot", vessels: [...cache.values()] }),
  );
});

function broadcast(vessel: Vessel) {
  const payload = JSON.stringify({ type: "update", vessels: [vessel] });
  for (const c of wss.clients) {
    if (c.readyState === WebSocket.OPEN) c.send(payload);
  }
}

// ---------- Upstream AISStream connection ----------
function connectUpstream() {
  console.log("[ais] connecting…");
  const ws = new WebSocket("wss://stream.aisstream.io/v0/stream");

  ws.on("open", () => {
    console.log("[ais] connected, subscribing");
    ws.send(
      JSON.stringify({
        APIKey: KEY,
        BoundingBoxes: [BBOX],
        FilterMessageTypes: ["PositionReport", "ShipStaticData"],
      }),
    );
  });

  ws.on("message", (raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      const type = msg.MessageType;
      const meta = msg.MetaData ?? {};
      const mmsi: number | undefined = meta.MMSI;
      if (!mmsi) return;

      const prev = cache.get(mmsi) ?? ({ mmsi, lat: 0, lon: 0, updatedAt: 0 } as Vessel);

      if (type === "PositionReport") {
        const r = msg.Message?.PositionReport;
        if (!r) return;
        const lat = r.Latitude;
        const lon = r.Longitude;
        const sog = r.Sog;
        // Quality filter: bad coords or anomalous speed (AIS jamming common here)
        if (
          typeof lat !== "number" ||
          typeof lon !== "number" ||
          Math.abs(lat) > 90 ||
          Math.abs(lon) > 180 ||
          (typeof sog === "number" && sog > 50)
        ) {
          return;
        }
        const v: Vessel = {
          ...prev,
          mmsi,
          lat,
          lon,
          sog,
          cog: r.Cog,
          heading: r.TrueHeading === 511 ? undefined : r.TrueHeading,
          name: prev.name ?? meta.ShipName?.trim(),
          updatedAt: Date.now(),
        };
        cache.set(mmsi, v);
        broadcast(v);
      } else if (type === "ShipStaticData") {
        const s = msg.Message?.ShipStaticData;
        if (!s) return;
        const v: Vessel = {
          ...prev,
          mmsi,
          name: s.Name?.trim() || prev.name,
          callSign: s.CallSign?.trim(),
          imo: s.ImoNumber,
          shipType: s.Type,
          destination: s.Destination?.trim(),
          updatedAt: Date.now(),
        };
        cache.set(mmsi, v);
        if (v.lat && v.lon) broadcast(v);
      }
    } catch (e) {
      console.error("[ais] parse error", e);
    }
  });

  ws.on("close", () => {
    console.warn("[ais] closed, reconnecting in 3s");
    setTimeout(connectUpstream, 3000);
  });
  ws.on("error", (e) => {
    console.error("[ais] error", (e as Error).message);
    ws.close();
  });
}

// Periodic cache cleanup
setInterval(() => {
  const cutoff = Date.now() - STALE_MS;
  for (const [k, v] of cache) if (v.updatedAt < cutoff) cache.delete(k);
}, 60_000);

connectUpstream();
httpServer.listen(PORT, () => {
  console.log(`proxy listening http://localhost:${PORT}`);
  console.log(`  GET  /vessels   snapshot`);
  console.log(`  WS   /ws        live feed`);
});
