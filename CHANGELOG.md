# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Torrent Wire: Local torrent release desk with multi-indexer search, scheduled feeds and one-click sending to qBittorrent, Transmission or qui with categories.
- New Features section in README with expanded description of capabilities.
- Dockerfile and docker-compose.yml for containerized deployment.
- GHCR workflow (.github/workflows/docker.yml) for multi-arch image builds and pushes.
- Unraid template in `unraid-configs` with links to `wildfirebill-arrrs/torrent-wire`.
- Indexers tab shortcut: "From Prowlarr" button opening the catalog browser.
- Prowlarr base URL dropdown now resolves from definition `getUrls` provider action.
- Package.json keywords expanded with `self-hosted`, `docker`, `unraid`.

### Changed
- README: Added hero screenshot, Screens gallery, and AI Assistance Disclosure section.
- README Docker section now documents prebuilt GHCR image and Unraid setup steps.
- README port override support (PORT env var) and Unraid appdata permission guidance.
- Connections Page: Added Prowlarr catalog shortcut in Indexers tab UI.
- IndexerModal: updated for new Prowlarr integration patterns.
- Prowlarr catalog: base URL dropdown now populates from definition `indexerUrls` field.
- `buildCatalogEntries` now falls back preset indexerUrls to parent definition.
- `withProviderOptions()` resolves `getUrls` provider fields into dropdowns.
- IndexerModal test added for base URL dropdown resolution.
- Port default changed to 9292 for local runs (env var PORT).

### Fixed
- Prowlarr schema: base URL field now shows mirror URLs from definition instead of empty textbox.
- `buildCatalogEntries`: proper fallback from presets to parent definition for `indexerUrls`.
- `withProviderOptions()` correctly maps provider fields and defaults to first URL.
- README: Fixed image path references to resolve correctly in published format.
- NUL file removed from git history.

### Security
- No security vulnerabilities introduced in this release.
