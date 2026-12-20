# Torrent Wire

[![Node.js 22.12+](https://img.shields.io/badge/node-%E2%89%A522.12-5FA04E?logo=node.js&logoColor=white)](https://nodejs.org)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

A local release desk for torrents. Connect Torznab-compatible indexers, Jackett, and Prowlarr. The wire refreshes on the schedule you choose (every five minutes by default), and you send releases to qBittorrent, Transmission, or qui in one click, with a category for your client.

![Torrent Wire: The Wire page with the latest edition](<screenshots/frontpage.JPG>)

## Features

- Multi-indexer search across Torznab indexers, Jackett and Prowlarr
- Scheduled feed refresh (every 5 minutes by default) with a per-indexer refresh log
- One-click sends to qBittorrent, Transmission and qui, with category defaults per indexer and media type
- Duplicate-send guard and full send history
- Secrets encrypted at rest (AES-256-GCM) on your own machine
- One process serves the API and the web UI on port 8787

## Requirements

- Node.js 22.12 or newer (tested on Node 24)
- npm 10 or newer
- A modern browser

## Run it

On Windows, double-click `start.bat`. It checks Node.js, installs dependencies, builds the web UI when needed, starts Torrent Wire on the first free port from `8787`, and opens the browser. Keep the window open while you use the app. Set `PORT` to make it use a specific port.

Or run it by hand:

```bash
npm install
npm run build
npm start
```

Open [http://127.0.0.1:8787](http://127.0.0.1:8787). The server listens on `127.0.0.1` only and serves the built web UI.

For development with hot reload:

```bash
npm run dev
```

This starts the API on `127.0.0.1:8787` and Vite on `127.0.0.1:5173`. Open the Vite URL. Vite sends `/api` requests to the API server.

Environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8787` | Port for the API and web UI |
| `HOST` | `127.0.0.1` | Address to bind |
| `TORRENT_WIRE_DATA_DIR` | `./data` | Folder for config, state, and the encryption key |
| `WIRE_DATA_DIR` | `./data` | Fallback for the data folder when `TORRENT_WIRE_DATA_DIR` is not set |

### Docker

```bash
docker compose up -d --build
```

Open [http://127.0.0.1:8787](http://127.0.0.1:8787). The container sets `HOST=0.0.0.0` (required to be reachable through a published port) and keeps `data/` in the `torrent-wire-data` named volume, so config, state, and `secret.key` survive rebuilds. Back up that volume like you would the `data` folder.

Torrent Wire has no authentication of its own. The Compose file publishes the port on all interfaces; change it to `"127.0.0.1:8787:8787"` if you don't want it reachable from your network, or put an authenticating reverse proxy in front of it.

Or without Compose:

```bash
docker build -t torrent-wire .
docker run -d --name torrent-wire -p 8787:8787 -v torrent-wire-data:/app/data torrent-wire
```

Prebuilt multi-arch images (`linux/amd64`, `linux/arm64`) are published to GitHub Container Registry on every push to `main`:

```bash
docker run -d --name torrent-wire -p 8787:8787 -v torrent-wire-data:/app/data ghcr.io/wildfirebill-arrrs/torrent-wire:latest
```

### Unraid

A Community Applications template is published in [`wildfirebill-unraid/unraid-configs`](https://github.com/wildfirebill-unraid/unraid-configs):

- Template URL: `https://raw.githubusercontent.com/wildfirebill-unraid/unraid-configs/main/templates/torrent-wire/torrent-wire.xml`
- Image: `ghcr.io/wildfirebill-arrrs/torrent-wire:latest`
- Web UI: port `8787`
- Appdata: `/mnt/user/appdata/torrent-wire` mapped to `/app/data` (must be writable by uid 1000)

In Unraid, open **Docker → Add Container**, paste the template URL, adjust the port or appdata path if needed, and apply. The GHCR package must be public, or Unraid needs registry credentials configured, before it can pull the image.

## What it connects to

| Service | Role | Credentials |
| --- | --- | --- |
| Torznab indexers | Feed and search sources | API key |
| Jackett | Search proxy over the trackers Jackett manages | API key |
| Prowlarr | Import existing Torrent indexers, or add new ones from its catalog | API key |
| qBittorrent | Download client | Web UI username and password, or none when login bypass is on |
| Transmission | Download client | RPC username and password, or none when RPC authentication is off |
| qui | Download client manager for one or more qBittorrent instances | qui API key |

Notes:

- **Jackett is not a download client.** Its API cannot receive torrent files. In Torrent Wire it is a search and feed source. Sends always go to qBittorrent, Transmission, or a qui instance.
- **qui.** qui manages one or more qBittorrent instances behind one API. Add a **qui** client in the Delivery tab, enter the qui URL and an API key, then click **Load instances** and choose an instance. Add one client in Torrent Wire for each qui instance you want in the Send tray. The API key needs `Instances: read` and `Torrents: read/write`; an instance limit on the key works too. Torrent Wire lists categories from the chosen instance and sends torrents or magnets through qui to that instance. The API key is stored encrypted, like other client passwords.
- **Categories.** Each download client has a client default category. In the client editor you can also set category defaults by indexer or by media type (Movies, TV, Audio, Books, Software, Games, Adult, Other). On send, Torrent Wire uses this order: the Send tray category, the indexer default, the media type default, then the client default. The category picker reads the category list from qBittorrent or from the chosen qui instance and remembers recent categories for each client. You can also type a custom category. qBittorrent and qui receive it as the torrent category. Transmission 4 (RPC 17 or newer) receives it as a label. Torrent Wire checks the Transmission RPC version and warns you when labels are not supported; older Transmission versions receive the torrent without a label.
- **Torrents and magnets.** When you send a release, the server downloads the `.torrent` with your indexer key and uploads it to the client. Magnet links go straight to the client. If the `.torrent` download fails, the server falls back to sending the download link.
- **Duplicate guard.** Releases already sent to a client are marked on the wire and in search results. A second send of the same release to the same client is blocked. To send another copy, tick **Send a second copy** in the Send tray. The API also accepts `allowDuplicate: true` on `/api/send`. Sending the same release to a different client is allowed.
- Prowlarr indexers are fetched through Prowlarr's Torznab proxy. Prowlarr tests new indexers before it saves them.
- **Jackett path.** Torrent Wire uses Jackett's all-indexers Torznab path: `/api/v2.0/indexers/all/results/torznab/api`.

## The web UI

- **The Wire** — the latest edition, grouped by release. Releases that match across indexers merge into one card, with each source, size, seeder count, and leecher count available in the Send tray. Category and indexer filters work on the current edition. The search box runs a live query against every enabled indexer. The Send tray has a category override field.
- **Connections** — add, test, pause, edit, or remove indexers and download clients (qBittorrent, Transmission, and qui instances). The *Prowlarr & Jackett* tab holds the Prowlarr connection, Prowlarr import and catalog add flows, and Jackett setup.
- **Activity** — send history with category, transfer type, client reference and errors, plus the refresh log with per-indexer results.
- **Settings** — three groups of controls:
  - **Dark mode** applies at once and is saved in this browser. The light palette is the default.
  - **Auto refresh** turns the schedule on or off and sets the interval (1, 5, 10, 15, 30, or 60 minutes). Changes apply when you save. Turn it off to refresh only when you press "Refresh now".
  - **Release groups** filters the feed and search results by the trailing group name in a release title (for example `NTb` or `FLUX`). Choose **Show all**, **Hide listed**, or **Only listed**, then add group names to the list. Invalid group names and an empty **Only listed** list are rejected. Changes apply when you save, without another refresh.

The top bar and sidebar show the countdown to the next refresh, the current interval, and an off state when auto refresh is paused. The UI polls status every 5 seconds and reloads the feed after each refresh. "Refresh now" starts a refresh by hand. Turning auto refresh off stops the timer and starts no refresh at startup. Changing the interval schedules the next refresh from the last completed refresh.

### Screens

| Connections | Activity |
| :---: | :---: |
| ![Connections: Delivery tab with qui download clients](<screenshots/dl client.JPG>) | ![Activity: refresh log with per-indexer results](<screenshots/logs.JPG>) |
| **Send tray: source** | **Send tray: category** |
| ![Send tray: choosing the source indexer](<screenshots/selectable source.JPG>) | ![Send tray: choosing a category](<screenshots/selectable categories.JPG>) |
| **Category defaults per indexer or media type** | **Settings** |
| ![Client editor: category defaults by indexer](<screenshots/custom default categories per tracker.JPG>) | ![Settings: dark mode, auto refresh, release groups](<screenshots/settings.JPG>) |

## Data and secrets

Torrent Wire stores its data in `./data` (set `TORRENT_WIRE_DATA_DIR` or `WIRE_DATA_DIR` to use another folder):

- `data/config.json` — indexers, download clients, Prowlarr settings, and the Settings page values (auto refresh, interval, release group filter), with secrets encrypted.
- `data/state.json` — feed releases, refresh log, send history, and health. Torrent download URLs and magnet links are encrypted.
- `data/secret.key` — the local encryption key for secrets (AES-256-GCM).

Back up `data/secret.key` together with `config.json` and `state.json`. If you lose the key, saved API keys and passwords cannot be decrypted and must be entered again. Do not share these files. Do not commit the `data/` folder.

API keys, passwords, and torrent links are never sent back to the browser. The UI shows only a masked hint (the last four characters of an API key). Error messages are redacted before they reach the UI or logs.

## Checks

```bash
npm run typecheck
npm test
npm run build
```

The tests use local mock servers and cover Torznab parsing, magnet links, scheduler behavior, settings and release group filtering, feed grouping, search, qBittorrent categories and uploads, qui instance listing and multi-instance sends, recent categories, category defaults by indexer and media type, Transmission RPC label support and version checks, duplicate-send blocking and resend confirmation, fallback sends, failure logging, secret redaction, and the Prowlarr flows.

## AI Assistance Disclosure

This project was developed with the assistance of AI coding tools (opencode running open-source models) for tasks such as code generation, review, refactoring, and documentation. All AI-generated code and content is human-reviewed before merging.
