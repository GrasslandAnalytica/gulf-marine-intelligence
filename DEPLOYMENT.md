# Gulf Marine Intelligence — Deployment Guide

## GMI Webmap (`ropme_map/`)
Static HTML — no build step required.

```bash
cd ropme_map
python3 -m http.server 8000
# → http://localhost:8000
```

## Hormuz AIS Tracker (`hormuz_tracker/`)
React + Vite frontend + Node proxy backend.

```bash
cd hormuz_tracker
npm install

# Terminal 1 — proxy
AISSTREAM_KEY=your_key npm run proxy
# → http://localhost:8787

# Terminal 2 — frontend
npm run dev
# → http://localhost:5173
```

## Environment Variables
| Variable | Default | Description |
|---|---|---|
| `AISSTREAM_KEY` | (hardcoded fallback) | AISStream.io API key |
| `PORT` | `8787` | Proxy server port |
| `VITE_PROXY_HTTP` | `http://localhost:8787` | Frontend → proxy HTTP URL |
| `VITE_PROXY_WS` | `ws://localhost:8787/ws` | Frontend → proxy WebSocket URL |
