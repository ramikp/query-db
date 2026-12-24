# Changelog

Notable changes to QueryDB. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Fixed

- Reconnecting after a disconnect no longer shows the database, schema list and objects from the earlier session.
- Changing an open connection's host, port, user, password, database or TLS settings now disconnects it, so the next open uses the new settings.

### Changed

- The welcome screen shows every saved connection, as a list, most recently used first, or as a folder tree (the folder of the last-used connection starts expanded). The list is the default and your choice is remembered. This replaces the Recent view.
- The AI assistant now uses tool calling: it runs read queries itself, reads the first 30 rows of each result, fixes a query that fails, and makes CSV files for export questions (a Download button appears under its reply). Only a single plain read query is run; anything that writes is shown for you to run. Settings has a "Share result rows with the assistant" switch: off, it only sees column names and row counts. Servers or models without tool support, and MongoDB, Neo4j, Redis and OpenSearch connections, keep the previous write-it-and-you-run-it flow.

### Added

- Data quality checker, a second agent: it plans an audit (empty values, duplicate ids, rows pointing at nothing, impossible or inconsistent values), runs one count query per check with the same retry and Stop behaviour, and reports the problems rated High, Medium or Low.
- Data analyst, a sample agent in the AI panel: pick it on the start screen or from the pills above the question box. It runs as a graph: plan the checks, write and run one read query per check (a failed query is fixed and retried up to 3 times), review the findings, then write a report. Each stage shows as a step. Type a goal first, or run it as is. It works with any model, tool calling or not, on SQL connections. A new Stop button ends a run after the call in progress. Every model call an agent makes carries an `x-agent-id` header (such as `data-analyst`). Settings has an optional Agent model (same server) for agents, such as a stronger model than the chat uses.
- Truncate: right-click a table or collection in the sidebar, or use the button on its Structure tab, to delete every row and keep the table. You type its name to confirm, and the SQL is shown first. SQLite, DuckDB and Firebird use `DELETE FROM`; MongoDB uses a `delete` command.
- Firebird: browse and edit like any SQL database (Firebird 3 or newer), over the pure-Rust rsfbclient driver (no fbclient library needed). The Database field is the path or alias on the server. Read-only connections use a read-only transaction.
- SAP HANA: browse and edit like any SQL database, over the pure-Rust hdbconnect driver (nothing to install). Tick TLS for HANA Cloud (port 443). Read-only connections refuse writes and roll back.
- IBM Db2: browse and edit like any SQL database (LUW). QueryDB includes the ODBC driver manager; you only need IBM's free "Data Server Driver for ODBC and CLI" (clidriver), unpacked to ~/clidriver or named by DB2_CLI_DRIVER_INSTALL_PATH. Db2 has no read-only switch, so read-only connections refuse writes and roll back.
- Oracle: browse and edit like any SQL database. Needs Oracle Instant Client (the free Basic or Basic Light download) installed on the machine; QueryDB says so if it is missing. Connect with a service name such as FREEPDB1.
- SQL Server and Azure SQL: browse and edit like any SQL database, with the databases switchable from the header. Connections are always encrypted; tick "Trust the server certificate" for local or self-signed servers. Read-only connections run each batch in a transaction that is rolled back.
- DuckDB: open a `.duckdb` file (or start in memory) from the picker or "Open file", and work with it like any SQL database. DuckDB is built into the app, so the app is larger and a first build takes noticeably longer.
- Redis and Valkey: keys are listed in the sidebar and open by type (strings, hashes, lists, sets, sorted sets, streams); the query tab takes redis-cli style commands, and read-only connections refuse commands the server flags as writes.
- Apache Druid, ClickHouse, Trino, Turso (libSQL), Cloudflare D1, Databricks SQL and Snowflake: browse tables and run SQL over HTTP (browse and query only, no grid edits). Elasticsearch connects with the OpenSearch driver, and Amazon Redshift with the PostgreSQL one.
- OpenSearch: browse indexes and documents, and run REST requests (`GET my-index/_search` plus a JSON body, or the SQL plugin) from the query tab. Basic auth and https are supported; read-only connections refuse writes.

## [1.6.0] - 2026-12-17

### Changed

- Query history, saved queries and AI conversations are now saved encrypted in a local SQLite file, with the key in the system password store. Existing entries are moved over on first use.

### Added

- AI assistant panel (⌘J): ask for a query in plain words, or explain, optimize and fix the current one. Works with any OpenAI-compatible server, local or cloud, with your own key. Conversations are saved per connection on your computer. The panel can fill the workspace.

## [1.5.2] - 2026-12-10

### Added

- In-app updates: the start screen shows when a newer version is available, and **Update now** installs it and restarts. Versions up to 1.5.1 need one manual download first.

### Changed

- The start screen's left panel shows the version, a short description and the supported databases.

### Fixed

- The window opens maximized again.

## [1.5.1] - 2026-12-10

### Fixed

- Release builds failed on an invalid Windows installer setting in `tauri.conf.json`. The license file is now set under `bundle`, so 1.5.0 was never published and 1.5.1 carries its changes.

## [1.5.0] - 2026-12-10

### Added

- The new-connection picker is a compact two-step modal.
- Connections can be grouped into folders on the start screen.
- The welcome screen has a narrower left panel and an empty state when nothing is saved.
- The docs site is a static HTML landing page.

### Changed

- The window always opens maximized, so the animated resize between home and workspace is gone.
- Linux releases no longer build a Snap or a `.deb`; the AppImage is the Linux download.

## [1.4.1] - 2026-12-09

### Changed

- macOS builds are ad-hoc signed, and signed and notarized once Apple credentials are set up.
- Releases ship only the macOS DMGs (Apple Silicon and Intel), the Windows x64 installer and the Linux x64 AppImage.

## [1.4.0] - 2026-12-09

### Added

- Edit rows in the grid: change cells, add or delete rows, then save them all (⌘S) or discard them.
- Table tabs page through rows, can number rows and hide columns. New table opens as a tab.
- Table and database diagrams (⌘E), with export to PNG or SVG.
- Query history also lists the statements the app runs for you.
- Diagrams and table views are kept once loaded. Refresh (⌘R) reads them again.
- Neo4j connections: browse node labels and relationship types, run Cypher, and see a diagram of how labels relate.
- Open a CSV, TSV or Parquet file (⌘O), or a folder of them, and query with SQL. Each file is a table. Data opens read-only. The diagram links `<table>_id` columns to that table's `id` when the values match.

### Changed

- Tables load 50 rows per page by default (was 200).

### Fixed

- SQLite connections opened from Windows paths are named after the file, not the whole path.
- Reopening a query from history uses the tab that already has it.

## [1.3.1] - 2026-12-04

### Fixed

- Windows installers (x64 and arm64) are attached to the release again. In 1.3.0 the Windows build stopped at the code-signing step, so no installer was published. The installers are unsigned until the project is accepted by SignPath Foundation, so Windows SmartScreen warns on first launch.

## [1.3.0] - 2026-12-02

### Added

- Double-click a cell in a table or query result to edit it (PostgreSQL, MySQL and SQLite tables with a primary key).
- Downloads for Windows (x64 and arm64) and Linux (x64 and arm64: AppImage, DEB and RPM), and separate macOS builds for Apple Silicon and Intel.
- A centred start-up loader that fades into the start screen.
- Windows: the window glides between the home and workspace sizes, and the title bar takes the colour of the current page (Windows 11).

### Changed

- New QueryDB logo for the app icons and the Welcome screen.
- The dark theme is a neutral grey instead of blue-tinted, with higher contrast for text, borders and selected rows.

## [1.2.0] - 2026-12-01

### Added

- Suggestions while typing in SQL query tabs: keywords, tables and columns.
- **Beautify** button to format a query or the selection.
- **Stop** button to cancel a running query (PostgreSQL and MySQL).
- A hint when PostgreSQL reads a double-quoted value as a column name.

### Changed

- New light and dark colours with higher contrast.
- Query errors are centred with an icon.
- The row limit menu and **Export CSV** show only when a query returned rows.
- Welcome screen: database badges match the New connection tiles.
- Updated app icons.
- Windows ships as a `-setup.exe` installer instead of `.msi`. If you installed the `.msi`, uninstall it first.

### Fixed

- **Export CSV** no longer saves the previous result after a failed query.

## [1.1.0] - 2026-11-30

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

[1.4.0]: https://github.com/ramikp/query-db/compare/v1.3.1...v1.4.0
[1.3.1]: https://github.com/ramikp/query-db/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/ramikp/query-db/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/ramikp/query-db/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/ramikp/query-db/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/ramikp/query-db/releases/tag/v1.0.0
