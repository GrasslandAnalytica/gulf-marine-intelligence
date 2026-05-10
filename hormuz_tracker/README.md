# Hormuz AIS Live Tracker

Real-time vessel tracking for the Strait of Hormuz.
- **Backend** (`server.ts`): Node/TS proxy holding one upstream WebSocket to AISStream.io. Filters bad data (no coords, speed > 50 kn) common from AIS jamming in the region. Caches last-known positions per MMSI in memory.
- **Frontend** (`src/Map.tsx`): MapLibre GL JS map with a single GeoJSON source updated as `PositionReport` / `ShipStaticData` arrive. Click any vessel for name, MMSI, IMO, speed, course, destination.

## Setup

```bash
cd hormuz_tracker
npm install   # or: bun install
```

## Run

In two terminals:

```bash
# 1. Proxy (keeps your AISStream key off the browser)
AISSTREAM_KEY=your_key_here npm run proxy
# → http://localhost:8787  (GET /vessels, WS /ws)

# 2. Frontend
npm run dev
# → http://localhost:5173
```

If you skip `AISSTREAM_KEY`, the dev fallback in `server.ts` is used.

## Initial load — why the map isn't empty

A live AIS WebSocket feed only emits positions as ships transmit. A brand-new
client could otherwise stare at an empty map for tens of seconds. We solve it
with **two layers of cached state**:

1. **Server-side cache.** `server.ts` keeps `Map<MMSI, Vessel>` of every vessel
   seen in the bounding box (last 30 min). It survives across browser refreshes
   as long as the proxy stays up.
2. **Client bootstrap.** On mount, `Map.tsx` does:
   - `GET /vessels` → seeds the GeoJSON source with the cached snapshot
     so the map renders ships on the first paint.
   - then opens the WebSocket. The proxy also re-sends a `snapshot` message
     to every new WS client (belt-and-suspenders) and follows up with
     `update` deltas as new AIS packets arrive.

Trade-off: cached positions can be a few minutes stale until the next live
update for that MMSI. `vessel.updatedAt` lets the UI dim or hide stale icons
if you want.

## Geofence
Bounding box used in both proxy subscription and (implicitly) the map view:
`[[25.0, 54.0], [28.0, 57.0]]` — Strait of Hormuz.

## Ocean Health Panel

A collapsible overlay panel (top-right) adds three optional environmental layers:

| Toggle | Source | Layer ID |
|---|---|---|
| Sea Surface Temp (SST) | NASA GIBS / JPL MUR (WMTS, ~48 h lag) | `noaa-sst-layer` |
| Heat Stress (DHW) | NOAA CoralTemp via ERDDAP WMS | `noaa-dhw-layer` |
| Aqualink Reef Sites | api.aqualink.org GeoJSON points | `aqualink-sites-layer` |

**Attribution required in production:**
- SST: "Sea Surface Temperature data courtesy of NASA GIBS / JPL MUR"
- DHW: "Degree Heating Weeks data courtesy of NOAA Coral Reef Watch / CoralTemp"
- Reef sites: "Reef monitoring sites courtesy of Aqualink (aqualink.org)"

**Aqualink CORS fallback:** if the browser cannot reach `api.aqualink.org` directly,
the frontend automatically retries via the proxy at `GET /aqualink-sites` (served by
`server.ts` with a 10-minute cache).

**Z-order:** basemap → SST → DHW → Aqualink sites → vessels. Vessel click events
always take priority.

## Notes
- The default MapLibre style (`demotiles.maplibre.org`) is fine for dev. For
  production, use a MapTiler / Stadia / self-hosted style — set
  `style:` in `Map.tsx` accordingly. No access token required for MapLibre.
- The `sog > 50 kn` filter is intentionally loose; tighten to 40 if you still
  see jumpy traces.
- For deployment, run `server.ts` on any Node host (Render, Fly, a small VPS).
  Cloudflare Workers can't hold a long-lived outbound WebSocket reliably.
