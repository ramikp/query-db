# Changelog

Notable changes to QueryDB. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [1.1.0] - Unreleased

### Added

- Apache License 2.0. A copy is included in the app packages.
- Install steps for the Windows warnings on unsigned builds.
- Draft code signing policy.

### Changed

- New app icon.
- Redesigned connection form: paste a connection string, or fill in grouped fields.
- Welcome screen: centred left panel, neutral graphite in dark theme.
- Database picker lists planned databases under *Coming soon*.
- Equal gaps between the sidebar, sheet and history panel.
- The Rust core is split into modules.

### Fixed

- The welcome window can no longer be maximized, including by double-clicking it.
- Windows and Linux: restoring a maximized window keeps it on the current monitor.

## [1.0.0] - 2026-11-29

First stable release.

- Connections to PostgreSQL, MySQL, MariaDB, SQLite and MongoDB, and services that speak their protocols, with tags and passwords kept in the system credential store.
- Workspace with tables, views, functions and collections, data, structure and index views, and dialogs to add, create and drop.
- Query editor with syntax highlighting, query history and saved queries.
- Read-only mode, and light, dark and system themes.
- Builds for macOS, Windows and Linux.

[1.1.0]: https://github.com/ramikp/query-db/compare/v1.0.0...development
[1.0.0]: https://github.com/ramikp/query-db/releases/tag/v1.0.0
