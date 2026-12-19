# QueryDB

A fast, native, open-source database client for **macOS**, **Windows** and **Linux**. It connects to **PostgreSQL**, **MySQL**, **MariaDB**, **SQLite**, **MongoDB**, **Firebird**, **SAP HANA**, **IBM Db2**, **Oracle**, **SQL Server**, **DuckDB**, **Neo4j**, **Redis**, **Valkey**, **OpenSearch**, **Elasticsearch**, **Apache Druid**, **ClickHouse**, **Trino**, **Turso** and **Amazon Redshift**, opens **CSV** and **Parquet** files, and works with services that speak their protocols: Supabase, Neon, CockroachDB, YugabyteDB, Amazon Aurora, Google Cloud SQL, TiDB, PlanetScale and MongoDB Atlas.

- **Native and small.** A Tauri 2 app on the operating system's own webview, with no Electron.
- **Never freezes.** Every database call runs asynchronously, so the window stays responsive during slow queries.
- **Secure by default.** Passwords live in your operating system's credential store, never in plain files. Database values are always shown as text.
- **Light and dark.** System, Light or Dark.

## Download

Get the latest build from the [Releases page](https://github.com/ramikp/query-db/releases):

| System | File |
|---|---|
| macOS 12 or later (Apple Silicon and Intel) | `.dmg` |
| Windows | `-setup.exe` |
| Linux | `.AppImage` |

Or install from a package manager (Windows and macOS):

```sh
winget install Ramik.QueryDB            # Windows
brew install --cask ramikp/tap/querydb  # macOS
```

The builds aren't code-signed yet, so macOS and Windows warn on first launch. The [install guide](https://ramikp.github.io/query-db/install.html) shows how to open the app.

## Features

- **Connections:** paste a connection string or fill in the form, test it, tag it (`LOCAL`, `PROD`, your own) and keep several open at once.
- **Browsing:** tables, views, functions and collections, with search, tabs, and schema and database switching.
- **Tables:** data with infinite scroll, structure and indexes.
- **Changes:** add rows, columns and indexes, create tables and databases, drop with confirmation. Each shows the statement before it runs.
- **Queries:** editor with syntax highlighting, row limit, CSV export, history and saved queries.
- **Read-only mode:** per connection, with production clearly marked.
- **AI assistant (optional):** ask for a query in plain words, or explain, optimize and fix one, with a local model (Ollama, LM Studio) or your own API key. It sees names and types, never table rows, and nothing runs until you run it.

See the [user guide](https://ramikp.github.io/query-db/).

## Build from source

You need [Bun](https://bun.sh), [Rust](https://rustup.rs) and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your system.

```sh
bun install
bun tauri dev     # run the app
bun run check     # type-check the frontend
bun run test      # frontend tests
```

More in the [developer docs](https://ramikp.github.io/query-db/developer/README.html).

## Roadmap

- Edit cells in the grid, with a review step before committing
- SSH tunnels and custom SSL/TLS certificates
- CSV / JSON export from table views
- More engines (SQL Server, ClickHouse, Redis, …)
- Code signing, notarization and auto-update

## Code signing policy

[Code signing policy](https://ramikp.github.io/query-db/code-signing.html) (draft: releases are not signed yet)

## License

[Apache License 2.0](LICENSE)
