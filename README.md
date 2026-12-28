<p align="center">
  <img src="public/icon.png" alt="QueryDB" width="96" />
</p>

<h1 align="center">QueryDB</h1>

<p align="center">
  A fast, native, open-source database client for macOS, Windows and Linux.<br />
  One app for SQL, document, graph, key-value and search databases, and for CSV and Parquet files.
</p>

<p align="center">
  <a href="https://github.com/ramikp/query-db/releases/latest"><img alt="Download QueryDB" src="https://img.shields.io/badge/Download-QueryDB-2ea44f?style=for-the-badge&logo=github&logoColor=white" /></a>
  <a href="https://ramikp.github.io/query-db/"><img alt="User guide" src="https://img.shields.io/badge/User%20guide-read-0a84ff?style=for-the-badge&logo=readthedocs&logoColor=white" /></a>
  <a href="https://github.com/ramikp/query-db/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/ramikp/query-db?style=for-the-badge" /></a>
  <a href="LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/license-Apache%202.0-blue?style=for-the-badge" /></a>
</p>

## Why QueryDB

- **Native and small.** A [Tauri 2](https://tauri.app) app on the operating system's own webview, with a Rust core. No Electron.
- **Never freezes.** Every database call is asynchronous, so the window stays responsive during slow queries, and a long one can be stopped.
- **Safe by default.** Passwords and AI keys live in your system's credential store, never in plain files. Each change shows its SQL before it runs, and a connection can be read-only. Production connections are clearly marked.
- **Private.** No account, no telemetry. The optional AI assistant sees table and column names and types, never your rows, and runs nothing until you do.
- **Yours to tune.** One Settings dialog (⌘,) for theme, accent colour, the data grid, the SQL editor and the AI assistant, with a reset button for each section.

## Supported databases

| | |
|---|---|
| **Relational** | PostgreSQL, MySQL, MariaDB, SQLite, SQL Server, Oracle, IBM Db2, SAP HANA, Firebird, DuckDB, Amazon Redshift |
| **Document** | MongoDB |
| **Graph** | Neo4j (Cypher) |
| **Key-value** | Redis, Valkey |
| **Search** | OpenSearch, Elasticsearch |
| **Analytics and cloud (browse and query)** | Apache Druid, ClickHouse, Trino, Turso (libSQL), Cloudflare D1, Databricks SQL, Snowflake |
| **Files** | CSV, TSV and Parquet, singly or as a folder, queried with SQL |

Services that speak these protocols work too: Supabase, Neon, CockroachDB, YugabyteDB, Amazon Aurora, Google Cloud SQL, TiDB, PlanetScale and MongoDB Atlas.

Oracle needs the free [Instant Client](https://www.oracle.com/database/technologies/instant-client.html) installed, and Db2 needs IBM's free ODBC and CLI driver. QueryDB tells you if one is missing. Everything else needs nothing installed.

## Download

Get the latest build from the [Releases page](https://github.com/ramikp/query-db/releases/latest):

| System | File |
|---|---|
| macOS 12 or later (Apple Silicon and Intel) | `.dmg` |
| Windows | `-setup.exe` |
| Linux | `.AppImage` |

Or use a package manager:

```sh
winget install Ramik.QueryDB            # Windows
brew install --cask ramikp/tap/querydb  # macOS
```

The builds aren't code-signed yet, so macOS and Windows warn on first launch. The [install guide](https://ramikp.github.io/query-db/install.html) shows how to open the app. Once installed, QueryDB tells you when a new version is out and updates itself.

## What you can do

**Connect**
- Paste a connection string or fill in the form, test it, tag it (`LOCAL`, `PROD`, your own) and group connections into folders.
- Keep several connections open at once and switch between them.
- Reopen your last connection on start, if you like.

**Browse and edit**
- Tables, views, functions and collections, with search, tabs, and schema and database switching.
- Data with infinite scroll, structure, indexes and DDL. Large tables can show an estimated row count so they open fast.
- Edit cells in the grid, add and delete rows, then save or discard them all together.
- Add columns and indexes, create and drop tables and databases, truncate. Each shows the statement first.
- Diagrams of a table or a whole database (⌘E), exported as PNG or SVG. Hover a table to see which tables it points at and which point at it.

**Query**
- Editor with syntax highlighting, suggestions for keywords, tables and columns, auto-closing, beautify and your choice of indentation.
- Query parameters (`:name`, `$name`, `@name` or `{{name}}`) filled in from a dialog before the query runs.
- Row limits, a query time limit, a stop button, CSV export, history and saved queries. History is encrypted on disk.

**Ask an AI (optional)**
- Press ⌘J to ask for a query in plain words, or to explain, optimize and fix one.
- Use a local model (Ollama, LM Studio) or your own key with Anthropic, OpenAI, Google, GitHub Models, OpenRouter, DeepSeek or any OpenAI-compatible server. Keep several servers and switch between them.
- Agents for analysing data and checking its quality: they plan a few read-only queries, run them and report what they found.

**Make it yours**
- Light, dark or match the system, with an accent colour.
- Row density, NULL text, striped rows, wrapping, monospace and copy-row format for the grid.

## Build from source

You need [Bun](https://bun.sh), [Rust](https://rustup.rs) and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your system.

```sh
bun install
bun tauri dev     # run the app
bun run check     # type-check the frontend
bun run test      # frontend tests
```

The frontend is Svelte 5 and TypeScript in `ui/`, and the Rust core, with one module per database, is in `core/`. More in the [developer docs](https://ramikp.github.io/query-db/developer/README.html).

## Roadmap

- SSH tunnels and custom SSL/TLS certificates
- More export formats (JSON) from table views
- More engines
- Code signing and notarization

Have an idea or found a bug? [Open an issue](https://github.com/ramikp/query-db/issues). Pull requests are welcome too. See the [changelog](CHANGELOG.md) for what's new.

## Code signing policy

[Code signing policy](https://ramikp.github.io/query-db/code-signing.html) (draft: releases are not signed yet)

## License

[Apache License 2.0](LICENSE)
