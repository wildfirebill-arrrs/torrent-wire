# AGENTS.md — Torrent Wire

Project-specific agent instructions. Based on `G:\zed\agent_rules\languages\typescript-javascript.md` (TypeScript/JavaScript rules), plus the project facts below.

## Project facts

- Stack: Node.js >= 22.12, TypeScript strict, ESM, Express 5, zod, React 19, Vite 8, vitest. Package manager: npm (`package-lock.json`).
- Layout: `server/` API and services, `shared/` types and helpers, `web/src/` React UI, `tests/` vitest tests, `dist/web` build output, `data/` runtime data (do not commit).
- Scripts: `npm run typecheck`, `npm test`, `npm run build`, `npm start`, `npm run dev`.
- Run checks before saying work is done: `npm run typecheck && npm test && npm run build`.
- Env: `PORT` (default 8787; `0` or empty means 8787), `HOST` (127.0.0.1), `TORRENT_WIRE_DATA_DIR`, `WIRE_DATA_DIR`.
- Secrets are encrypted with AES-256-GCM in `data/secret.key`; never log or return secrets. Redact errors with `store.allSecrets()`.
- No built-in auth; the server binds to localhost by default.
- Windows dev machine. Shell is Git Bash. `cmd` is not on PATH; use `/c/Windows/System32/cmd.exe` with `MSYS2_ARG_CONV_EXCL='*'`. PowerShell: `/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe`.
- Keep Usenet Wire (`G:\zed\usenet\usenet_wire`, port 8787) running. Use `PORT=8788 npm start` for Torrent Wire locally.
- `npm start` runs `tsx server/index.ts` without watch: restart after server code changes. `npm run build` rebuilds `dist/web`.
- `start.bat` must keep CRLF line endings. Do not put a `for /f` with parentheses inside an `if (...)` block in it.
- Docs: `docs/PROJECT_STATE.md`, `docs/SPECS.md`, `docs/task.md`, `TODO.md`, `AGENTS.md`, `README.md` (ends with AI Assistance Disclosure). Update them after substantive progress. Create missing ones; do not rewrite existing ones just to refresh them.
- Never commit, push, or open PRs unless the user asks.

## Workflow

- On starting a new thread in an existing project, restore context first: read `docs\PROJECT_STATE.md`, `docs\task.md`, and `TODO.md`, then query mempalace (`mempalace_diary_read`, `mempalace_search`, `mempalace_kg_query`) if connected. If the mempalace tools are not available, say the server is not connected.
- After substantive progress (or when ending a session), update those docs and persist a checkpoint (`mempalace_checkpoint` or `mempalace_diary_write`) when mempalace is connected.

## Defaults

- TypeScript with `strict: true`; ESM everywhere (`"type": "module"`).
- vitest for tests.
- Runtime validation (zod) at every trust boundary: HTTP input, external APIs.
- Ask before adding dependencies; check `package.json` first.

## Verification

```sh
npm run typecheck        # tsc --noEmit for server and web
npm test                 # vitest run
npm run build            # vite build
```

## Conventions

- No `any`; use `unknown` + narrowing at boundaries.
- Prefer `satisfies` over bare annotations when shape-checking literals.
- Derive types from schemas (`z.infer<typeof X>`) instead of duplicating.
- Avoid non-null assertions (`!`); narrow explicitly.
- Match the existing code style; minimal surgical changes; no comments unless asked; handle errors explicitly.
- Do not commit lockfiles by hand; use npm.
- Respect `.editorconfig` and `.gitattributes`; new text files use LF, `start.bat` uses CRLF.
- When referencing code, cite `file_path:line_number`.

## Pitfalls

- Check `engines` field and Node version constraints before using newer APIs.
- Don't mix package managers in one repo (`package-lock.json` only).
- Do not stop the Usenet Wire server on port 8787.
- Process tools may leave child node servers running; check listeners with `Get-NetTCPConnection -LocalPort ... -State Listen`.
- The agent environment may set `PORT=0`.
