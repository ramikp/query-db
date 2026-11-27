# QueryDB

A fast, native macOS database client for **PostgreSQL**, **MySQL**, **SQLite** and **MongoDB**, plus anything that speaks their protocols (MariaDB, CockroachDB, YugabyteDB, Supabase, Neon, Amazon Aurora, Google Cloud SQL, TiDB, PlanetScale, MongoDB Atlas).

- **Native and small.** A Tauri 2 app (~10 MB) on the system WebKit, with no Electron.
- **Never freezes.** Every database call runs asynchronously on Tokio, so the window stays responsive during slow queries.
- **Secure by default.** Passwords live in the macOS Keychain, never in plain files. Database values are always rendered as text, so they can't inject HTML.
- **Modern frontend.** Svelte 5 + TypeScript, built with Vite and Bun.
- **Light and dark.** A System / Light / Dark toggle on every page (remembered; *System* follows macOS). Every colour is a CSS variable in `ui/app.css`.

## Pages

| Page | What it does |
|---|---|
| **Welcome (home)** | Shown on every launch. A connection bar that reads a pasted URL live (database, host, port, user, database; Supabase / Neon / Atlas … detected from the host) and opens the form pre-filled; **Set up manually** (⌘N); **Open file** (⌘O, native picker for SQLite files); **Recent**: the last three connections opened, with environment colour and time, and **View all** for the full list. |
| **Connections** | Saved connections as a list (logo, name, address, environment); click to connect, edit on hover. Environment filter (only environments in use), search. |
| **New connection** | **Choose a database:** 41 databases in five categories with search and category filters; the 13 QueryDB can connect to today are selectable, the rest are marked *Coming soon*. Picking one opens the **connection dialog** over the page. |
| **Connection dialog** | Modal used for new connections (over the picker), editing (over the list) and pasted URLs (over Welcome): name, environment, host + port, user, password, database (a file path for SQLite, an Atlas option for MongoDB); **Test**, **Save** (to the list), **Connect**, and **Delete** when editing. Esc or clicking outside closes it. |
| **Workspace** | Sidebar with the connection, table search, *SQL query* and tables / views / functions; data grid with infinite scroll (200 rows/page); structure view; SQL editor (`⌘ Enter` runs the selection or everything). |

## Developer docs

- **Using QueryDB:** [user guide](https://ramikp.github.io/query-db/) ([`docs/`](docs/))
- **Building and contributing:** [developer docs](docs/developer/README.md): PRD, architecture, design, rules, decisions, security, operations, memory

```sh
bun install
bun tauri dev
```

## Roadmap

- Edit cells in the grid with a "Commit changes" review step
- SSH tunnels and custom SSL/TLS certificates
- Native file picker for SQLite; CSV / JSON export
- More engines (SQL Server, ClickHouse, MongoDB, Redis, …)
- Windows and Linux builds
