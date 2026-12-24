# Torrent Wire — Specifications

## Purpose

Torrent Wire is a local release desk for torrents. It collects releases from Torznab-compatible indexers, Jackett, and Prowlarr, refreshes on a schedule, and sends releases to qBittorrent, Transmission, or qui with a category.

## Constraints

- Single Node.js process serves API and built web UI (`dist/web`), listens on `127.0.0.1` by default.
- Node.js >= 22.12, ESM (`"type": "module"`), TypeScript strict, zod validation at HTTP boundaries.
- No built-in authentication. Do not expose it to untrusted networks without a proxy.
- Secrets (API keys, passwords, download URLs, magnets) are encrypted at rest with AES-256-GCM (`data/secret.key`) and never sent back to the browser. The UI shows only a masked hint (last 4 characters of an API key). Error messages are redacted.
- Data folder: `./data`, overridden by `TORRENT_WIRE_DATA_DIR`, then `WIRE_DATA_DIR`. Files: `config.json`, `state.json`, `secret.key`.
- Environment: `PORT` (default `8787`, `0` or empty means `8787`), `HOST` (default `127.0.0.1`).

## Indexers

- Kinds: `torznab`, `jackett`, `prowlarr`.
- Jackett uses `/api/v2.0/indexers/all/results/torznab/api`.
- Prowlarr indexers are fetched through Prowlarr's Torznab proxy: `/api/v1/indexer/{id}/newznab`. New Prowlarr indexers are tested by Prowlarr before save.
- Feed refresh merges the same release across indexers into one card (best source first). Release group filter modes: `all`, `hide`, `only`; applied to feed and search results.

## Download clients

- Types: `qbittorrent`, `transmission`, `qui`. Type cannot change after creation.
- qBittorrent: Web UI username/password, or none when login bypass is on.
- Transmission: RPC username/password, or none when RPC auth is off. Labels need RPC 17+; the server checks the RPC version and warns when labels are not supported.
- qui: one Torrent Wire client per qui instance. API key is stored encrypted in the `password` field; username is blank.
  - `POST /api/downloaders/qui/instances` with `{ url, apiKey?, id? }` returns `QuiInstanceDto[] { id, name, connected }`. On edit it reuses the saved key. URL is normalized by stripping `/api`.
  - qui endpoints used: `GET /api/instances`, `GET /api/instances/{id}/app-info`, `GET /api/instances/{id}/categories`, `POST /api/instances/{id}/torrents` (multipart fields `torrent` singular, `urls`, `category`).
  - Auth header: `X-API-Key`. Key permissions: `Instances: read`, `Torrents: read/write`. Instance limits allowed.

## Sending and categories

- Send flow: download the `.torrent` with the indexer key and upload it; magnets go straight to the client; if the `.torrent` download fails, fall back to the download link.
- Category order on send: per-send override, indexer default (`categoryDefaults.byIndexer`), media type default (`categoryDefaults.byMediaType`), client default (`category`).
- Media type buckets: Movies, TV, Audio, Books, Software, Games, Adult, Other.
- qBittorrent and qui receive the category as the torrent category. Transmission 4 receives it as a label.
- Category picker reads the category list from qBittorrent or the chosen qui instance and keeps recent categories per client. Custom category text is allowed.
- Duplicate guard: same normalized title to the same client is blocked with `409`. Allowed with `allowDuplicate: true` on `/api/send` or by ticking "Send a second copy" in the Send tray. Sending to a different client is allowed.

## Settings

- `autoRefresh` (default on), `refreshIntervalMinutes` (1, 5, 10, 15, 30, 60; default 5), `releaseGroupMode`, `releaseGroups`.
- Auto refresh off: no timer and no refresh at startup; manual refresh still works. Interval change reschedules from the last completed refresh.
- Dark mode is client-side and stored in the browser.

## HTTP API

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/health` | `{ ok: true }` |
| GET | `/api/status` | Indexer counts, downloader counts, refresh state, settings |
| GET | `/api/feed` | Grouped feed |
| GET / PUT | `/api/settings` | Get or update settings; PUT reschedules |
| POST | `/api/refresh` | Manual refresh |
| POST | `/api/search` | Live search across enabled indexers |
| POST | `/api/send` | `ref`, `downloaderId`, `category?`, `allowDuplicate?` |
| GET | `/api/activity` | Send history and refresh runs (`limit` 1–200, default 50) |
| GET | `/api/indexers` | List indexers |
| POST | `/api/indexers/test` | Test input, optional `id` to reuse saved key |
| POST | `/api/indexers` | Create (201) |
| PUT / PATCH | `/api/indexers/:id` | Update, or set `enabled` |
| POST | `/api/indexers/:id/test` | Test saved indexer |
| DELETE | `/api/indexers/:id` | Delete |
| GET | `/api/downloaders` | List downloaders |
| GET | `/api/downloaders/:id/categories` | Categories, recent, label/RPC info |
| POST | `/api/downloaders/qui/instances` | List qui instances |
| POST | `/api/downloaders/test` | Test input, optional `id` |
| POST | `/api/downloaders` | Create (201) |
| PUT / PATCH | `/api/downloaders/:id` | Update, or set `enabled` |
| POST | `/api/downloaders/:id/test` | Test saved downloader |
| DELETE | `/api/downloaders/:id` | Delete |
| GET / PUT | `/api/prowlarr` | Prowlarr config |
| GET | `/api/prowlarr/indexers` | List Prowlarr indexers |
| POST | `/api/prowlarr/import` | Import by `ids` |
| GET | `/api/prowlarr/catalog` | Catalog summaries |
| GET | `/api/prowlarr/catalog/:id` | Catalog detail (12 hex chars) |
| POST | `/api/prowlarr/indexers` | Add indexer from catalog (201) |

Unknown `/api` routes return `404` JSON. Request body limit is 1 MB. The built UI gets a strict Content-Security-Policy; `/api` does not.

## Windows launcher (`start.bat`)

- Double-click to run. CRLF line endings.
- Checks that `node` runs and is >= 22.12; exits with a message and `pause` otherwise.
- Runs `npm install` when `node_modules` is missing; `npm run build` when `dist\web\index.html` is missing.
- Clears `PORT=0`; if `PORT` is not set, picks the first free port in 8787–8799 with PowerShell `TcpListener`; falls back to 8787.
- Prints the URL, opens the browser after 3 s in a hidden PowerShell window, then runs `npm start`. On failure prints a message and pauses.

## Tests

`npm test` runs 4 vitest files with local mock servers and stubs: Torznab parsing and helpers (`tests/torznab.test.ts`), scheduler (`tests/scheduler.test.ts`), settings and release groups (`tests/settings.test.ts`), and backend integration with mock indexers, qBittorrent, Transmission, qui, and Prowlarr (`tests/integration.test.ts`).
