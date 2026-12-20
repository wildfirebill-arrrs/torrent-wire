# Contributing to Torrent Wire

Thanks for taking a look. Torrent Wire is a small, self-hosted app, and
contributions of every size are welcome: bug reports, ideas, docs fixes, and
code.

## Requirements

- Node.js 22.12 or newer
- npm 10 or newer

## Set up

```bash
npm install
npm run dev
```

`npm run dev` starts the API on `127.0.0.1:8787` and Vite on
`127.0.0.1:5173`. Open the Vite URL.

## Before you open a pull request

Run the same checks CI runs:

```bash
npm run typecheck
npm test
npm run build
```

## Code style

- TypeScript, strict mode, in the style of the surrounding code
  (2-space indent, single quotes, semicolons).
- Keep `server/` free of imports from `web/`. Shared code belongs in
  `shared/`.
- Do not commit anything from `data/`, `dist/`, or `node_modules/`. They are
  gitignored; keep it that way. `data/secret.key` must never be committed.
- Never put real indexer or download client keys in code or tests. The tests
  use local mock servers.

## Tests

Behavior changes should come with tests under `tests/`. The existing tests
cover Torznab parsing, the scheduler, settings, feed grouping, search, and the
qBittorrent / Transmission send paths, categories, and labels, so there is
usually a nearby example to follow.

## Commits and pull requests

- Write a short, imperative commit subject (`Add category override`), and
  use the body for the why.
- One logical change per pull request.
- In the PR description, say what changed and why, link any related issue,
  and include a screenshot for UI changes.
- Keep the PR template checklist filled in.

## Reporting bugs and security issues

- Bugs and feature ideas: open an issue with the templates.
- Security problems: report them privately. See [SECURITY.md](SECURITY.md).
  Do not open a public issue for a vulnerability.
