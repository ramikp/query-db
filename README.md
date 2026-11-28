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

## Tech stack

| Layer | Tech |
|---|---|
| Desktop shell | [Tauri 2](https://tauri.app), with the dialog plugin for the native file picker |
| Backend | Rust (stable) + Tokio, [sqlx 0.8](https://github.com/launchbadge/sqlx) for Postgres / MySQL / SQLite, the official [mongodb](https://crates.io/crates/mongodb) driver, [keyring](https://crates.io/crates/keyring) for the Keychain |
| Frontend | [Svelte 5](https://svelte.dev) + TypeScript, built with [Vite](https://vite.dev); database logos from [Simple Icons](https://simpleicons.org) (CC0) |
| Package manager / runner | [Bun](https://bun.sh) |

## Project layout

```
QueryDB/
├── index.html                 # Vite entry
├── package.json               # Bun scripts: dev, build, check, tauri
├── vite.config.ts
├── ui/                        # Frontend (Svelte 5 + TypeScript)
│   ├── main.ts                # mounts App
│   ├── App.svelte             # page routing: welcome / connections → form → workspace
│   ├── app.css                # theme tokens (light + dark) and shared styles
│   ├── pages/                 # one file per screen
│   │   ├── Welcome.svelte         # first run
│   │   ├── Connections.svelte     # saved connections
│   │   ├── DatabasePicker.svelte  # new connection: choose a database
│   │   └── Workspace.svelte       # tables, data, structure, SQL, inspector
│   ├── components/
│   │   ├── shared/                # generic: Badge, Modal, Grid, NewTag, ThemeToggle
│   │   ├── connections/           # ConnCard, ConnectionDialog
│   │   ├── workspace/             # Workspace pieces: Sidebar, TabBar, TablePane, QueryEditor, HistoryDrawer,
│   │   │                          #   Switcher, LockSwitch, InfoDialog, EmptyState, table/column/index/row/drop dialogs
│   │   └── icons/                 # every icon: icons.ts (SVG by name), Icon.svelte, EmptyTables illustration
│   └── lib/
│       ├── api.ts             # typed wrappers for every Rust command
│       ├── kinds.ts           # all 41 database types (category, driver, logo), URL parser
│       ├── workspace.svelte.ts # shared workspace state (ws): connection, tables, tabs, actions
│       ├── history.svelte.ts  # query history + saved queries (localStorage, per connection)
│       ├── theme.svelte.ts    # theme choice → <html data-theme> + native title bar
│       └── kinds.test.ts
├── public/icon.png            # icon shown inside the UI
└── core/                      # Backend (Rust + Tauri)
    ├── src/main.rs            # entry point → app_lib::run()
    ├── src/lib.rs             # Tauri commands, saved connections, keychain
    ├── src/db.rs              # drivers, query execution, schema introspection
    ├── src/mongo.rs           # MongoDB: documents → grid, JSON commands
    ├── tauri.conf.json        # window, bundle, CSP
    ├── capabilities/          # Tauri permission set
    └── icons/                 # app icons (make_icon.py draws source.png)
```

### Rust commands (called through `ui/lib/api.ts`)

| Command | Purpose |
|---|---|
| `list_connections`, `save_connection`, `delete_connection` | Saved connections (JSON in the app config folder; passwords in Keychain) |
| `test_connection`, `open_connection` | Test a connection (returns round-trip ms) / open one for the workspace (records `last_used` for *Recent*) |
| `objects`, `structure` | Schema introspection per driver |
| `table_data` | Paged `SELECT *`; the first page also brings the total row count |
| `run_query` | Any SQL; for multi-statement scripts the last result set is shown |

Queries use sqlx's text protocol, so every column type (numeric, timestamptz, uuid, json, arrays, bytea) displays exactly as the database formats it.

### MongoDB

MongoDB uses the same screens with document-database wording:

- **Sidebar:** *Collections* and views of the chosen database (default `test`).
- **Data:** documents as rows, top-level fields as columns (nested objects/arrays shown as JSON).
- **Structure:** samples up to 100 documents and lists each field, the types seen and how many documents have it.
- **Query:** any database command as JSON, e.g. `{ "find": "users", "filter": { "plan": "pro" }, "limit": 50 }` or `{ "aggregate": "orders", "pipeline": [ … ] }`.
- **Connecting:** host, port, user, password, database, or tick *Use DNS seed list* for `mongodb+srv://` (Atlas). Pasting a `mongodb://` / `mongodb+srv://` URL on the Welcome page fills it all in. Credentials are passed to the driver directly (no URL-encoding) and authenticate against `admin`.

Each open database uses **one connection**, so `BEGIN` / `COMMIT` / `SET` carry across runs like in `psql`. While a long query runs, other requests wait for it.

### Where data is stored (macOS)

- Connections: `~/Library/Application Support/com.ramik.querydb/connections.json`
- Passwords: Keychain, service name `QueryDB`

## Development

### Prerequisites

- macOS 12+ with Xcode Command Line Tools: `xcode-select --install`
- Rust stable: `curl https://sh.rustup.rs -sSf | sh`
- Bun: `curl -fsSL https://bun.sh/install | bash`

### Run

```sh
bun install
bun tauri dev
```

This starts Vite on port 1420 and opens the app. Frontend edits hot-reload instantly; Rust edits rebuild and restart the app.

### Tests

```sh
bun run check                           # svelte-check + TypeScript
bun run test                            # frontend unit tests (connection URL parser)
cd core
cargo test                              # SQLite round-trip
QUERYDB_PG_USER=$USER cargo test        # also a read-only Postgres check against localhost:5432
QUERYDB_MONGO=1 cargo test mongo       # MongoDB against localhost:27017 (uses and drops a querydb_test database)
```

### Changing the app icon

```sh
python3 core/icons/make_icon.py /tmp/icon.png     # colours and shapes are at the top of the script
bun tauri icon /tmp/icon.png -o core/icons
rm -rf core/icons/android core/icons/ios
cp core/icons/128x128@2x.png public/icon.png
```

## Building and deployment (macOS)

### 1. Build

```sh
bun tauri build
```

Output:

- `core/target/release/bundle/macos/QueryDB.app`
- `core/target/release/bundle/dmg/QueryDB_<version>_<arch>.dmg`

### 2. Universal binary (Apple Silicon + Intel)

```sh
rustup target add aarch64-apple-darwin x86_64-apple-darwin
bun tauri build --target universal-apple-darwin
```

Output goes to `core/target/universal-apple-darwin/release/bundle/`.

### 3. Version bump

Change `"version"` in `core/tauri.conf.json` (the version macOS shows), `version` in `core/Cargo.toml` and `version` in `package.json`.

### 4. Code signing and notarization

Unsigned builds run on your own Mac, but Gatekeeper blocks them on other Macs. To distribute:

1. Join the [Apple Developer Program](https://developer.apple.com/programs/) and create a **Developer ID Application** certificate. Install it in your login keychain.
2. Find the signing identity:
   ```sh
   security find-identity -v -p codesigning
   ```
3. Create an [app-specific password](https://support.apple.com/en-us/102654) for your Apple ID.
4. Build. Tauri signs and notarizes automatically when these are set:
   ```sh
   export APPLE_SIGNING_IDENTITY="Developer ID Application: Your Name (TEAMID)"
   export APPLE_ID="you@example.com"
   export APPLE_PASSWORD="<app-specific password>"
   export APPLE_TEAM_ID="TEAMID"
   bun tauri build --target universal-apple-darwin
   ```
5. Verify:
   ```sh
   spctl -a -vvv -t install core/target/universal-apple-darwin/release/bundle/macos/QueryDB.app
   ```
   It should say `source=Notarized Developer ID`.

Keep these values in your shell or a password manager. Never commit them.

### 5. Release

Upload the `.dmg` (GitHub Releases, your website, …). Users open it and drag QueryDB into Applications.

- **CI:** [`tauri-apps/tauri-action`](https://github.com/tauri-apps/tauri-action) can build, sign, notarize and attach the DMG to a GitHub Release on every tag. Store the `APPLE_*` values (plus the certificate as base64 in `APPLE_CERTIFICATE` / `APPLE_CERTIFICATE_PASSWORD`) as repository secrets.
- **Auto-update (later):** [`tauri-plugin-updater`](https://v2.tauri.app/plugin/updater/) with a signed `latest.json`.

## Roadmap

- Edit cells in the grid with a "Commit changes" review step
- SSH tunnels and custom SSL/TLS certificates
- Native file picker for SQLite; CSV / JSON export
- More engines (SQL Server, ClickHouse, MongoDB, Redis, …)
- Windows and Linux builds

## Recommended IDE setup

[VS Code](https://code.visualstudio.com/) + [Svelte](https://marketplace.visualstudio.com/items?itemName=svelte.svelte-vscode) + [Tauri](https://marketplace.visualstudio.com/items?itemName=tauri-apps.tauri-vscode) + [rust-analyzer](https://marketplace.visualstudio.com/items?itemName=rust-lang.rust-analyzer)
