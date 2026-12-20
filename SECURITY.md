# Security Policy

## Supported versions

Torrent Wire is developed on `main`. Only the latest commit on `main` is
supported with fixes; there are no maintained release branches yet.

## Reporting a vulnerability

Please report security issues **privately**. Do not open a public issue.

If this repository is hosted on GitHub or another platform with private
security reporting, use the **Security** tab of the repository → **Report a
vulnerability**. Otherwise, contact the maintainer privately.

Include:

- What the issue is and where (file, endpoint, or UI page)
- Steps to reproduce, or a proof of concept
- The commit or version you tested
- The impact you believe it has

You can expect an acknowledgement as soon as possible, and a fix or an
explanation once the report is triaged. Credit is offered unless you prefer to
stay anonymous.

## What is in scope

Torrent Wire stores indexer and download client credentials on disk and talks
to user-configured servers, so the interesting areas are:

- Secret handling: `server/secret-box.ts`, redaction in `server/errors.ts`,
  and anything that could send a key, password, torrent URL, or magnet link
  back to the browser
- Server-side request handling: `server/net.ts`, `server/torznab.ts`,
  `server/prowlarr.ts`, `server/downloaders.ts`, `server/torrent.ts`
- Path handling around the data folder (`data/`, `TORRENT_WIRE_DATA_DIR`)
- The web UI (`web/`) for injection issues (XSS, unsafe HTML)

Out of scope: issues that require the attacker to already have local access to
the machine and the `data/` folder (including `data/secret.key`), and
vulnerabilities in the third-party indexers or download clients you connect.

## Please redact

Never attach `data/secret.key`, `data/config.json`, `data/state.json`, API
keys, passwords, torrent download URLs, or magnet links to a report. Mask keys
and use the placeholder servers from `tests/` when you need an example.
