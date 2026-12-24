# Torrent Wire — Project State

## Current status

Torrent Wire is a local torrent release desk, built from `G:\zed\usenet\usenet_wire` with the same setup, changed for torrents. It is runnable and working.

- One process serves the API and the built web UI on `127.0.0.1` (port `8787` by default).
- `npm run typecheck`, `npm test` (29 tests, 4 files), and `npm run build` pass as of 2026-12-24.
- The qui support, `start.bat`, README updates, and project docs are committed and pushed to `origin/main` (commit `1634f21` for the docs). The working tree is clean.

## What works

- Indexers: Torznab, Jackett (all-indexers Torznab path), and Prowlarr (proxy path `/api/v1/indexer/{id}/newznab`).
- Prowlarr connection, indexer import, catalog browse, and catalog add with field dropdowns resolved from definition URLs.
- Scheduled feed refresh (auto refresh on/off, interval 1/5/10/15/30/60 minutes, default 5), manual refresh, per-indexer refresh log.
- Search across all enabled indexers, grouped feed, release group filter (all/hide/only).
- Download clients: qBittorrent, Transmission, and qui.
- qui: add one Torrent Wire client per qui instance; `POST /api/downloaders/qui/instances` lists instances; sends use qui `POST /api/instances/{id}/torrents`; API key is stored encrypted in the `password` field.
- Categories: per-send override, then indexer default, then media type default, then client default. Transmission uses RPC labels (RPC 17+); qBittorrent and qui use the torrent category.
- Duplicate-send guard: same title to same client is blocked (409) unless `allowDuplicate: true` or the UI box "Send a second copy" is ticked.
- Secrets encrypted at rest (AES-256-GCM) in `data/secret.key`; error messages redacted.
- `start.bat`: Windows quick install/run launcher. Checks Node >= 22.12, installs deps if missing, builds the web UI if missing, picks the first free port in 8787–8799, opens the browser after 3 s, starts `npm start`, pauses on error. Uses CRLF line endings.
- Docker, Compose, GHCR workflow, and Unraid template exist.

## Known limits

- The browser-open line in `start.bat` was not tested (only a copy without it was tested).
- qui UI was verified against a mock server only; not viewed in a real browser with a real qui instance.
- Downloader type cannot be changed after creation; delete and re-add instead.
- Torrent Wire has no authentication of its own.

## Next steps

- Wait for user testing of qui support and `start.bat`; fix reported issues.
- Keep both servers running during development: Usenet Wire on 8787, Torrent Wire on 8788 (`PORT=8788 npm start`).

## Recent decisions

- Indexer kinds: `torznab`, `jackett`, `prowlarr`.
- Downloader types: `qbittorrent`, `transmission`, `qui`.
- qui auth header: `X-API-Key`. Needed key permissions: `Instances: read`, `Torrents: read/write`. Instance limits on the key are allowed.
- Stored qui fields: `quiInstanceId` (number | null), `quiInstanceName` (string). Category default label for qui is "Client default category"; only Transmission uses `label`.
- `start.bat` uses `node --version` (not `where`) to find Node, full PowerShell path `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`, treats `PORT=0` as unset, and keeps the port picker at top level after `:have_port` (a `for /f` with parentheses inside an `if (...)` block breaks cmd parsing).
- A previous review found open items that were not fixed (not requested): multi-source grouped release preview uses `item.bucketId` while the server uses the chosen source category; stale hidden category rules can block editor save/test; minor validation edges.

## Environment notes

- Windows, Git Bash shell. `cmd` is not on PATH: use `/c/Windows/System32/cmd.exe` with `MSYS2_ARG_CONV_EXCL='*'`. PowerShell: `/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe`.
- The agent environment may have `PORT=0` set; `server/index.ts` treats `PORT=0` or empty as 8787, and `start.bat` clears `PORT=0`.
- `data/config.json` holds encrypted config (at last check: 16 Prowlarr indexers, no download clients, auto refresh off).
- Local git config has `core.filemode false` so Windows mode bits (755 to 644) do not show as changes.
