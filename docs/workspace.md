# Workspace

[← User guide](index.md)

Opening a connection takes you to the workspace: a sidebar of tables on the left, tabs in the middle, and a toolbar along the top.

## The toolbar

From left to right:

| Button | What it does |
|---|---|
| Sidebar | Show or hide the sidebar (⌘\\) |
| Home | Back to the Welcome screen (⇧⌘H). The connection stays open in the background. |
| Connections | Switch to another saved connection, or disconnect one (⌘P) |
| Lock | Turn [read-only mode](#read-only-mode) on or off (⇧⌘L) |
| Database | Open another database on the same server (⌘D) |
| New query | Open a query tab (⌘T) |
| Connection bar | Shows the database type and version, TLS, name, database and tags. Click it for connection details (⌘I). |
| New table | Create a table (⇧⌘N). For MongoDB, a collection. |
| Refresh | Reload tables and data (⌘R) |
| History | Show or hide [query history](queries.md#history-and-saved-queries) (⌘Y) |
| Theme | System, Light or Dark |

## Browse tables

The sidebar lists **Tables**, **Views** and **Functions** (MongoDB: **Collections** and **Views**). Click a group heading to fold it.

- **Find a table:** type in the box at the top of the sidebar, or press ⌘K from anywhere.
- **Single-click** a table to preview it. The next single click replaces the preview.
- **Double-click** to keep the tab open, so the next table opens in a new tab.
- **Right-click** a table for **Open in tab** and **Drop**.

If your PostgreSQL database has several schemas, switch between them at the bottom of the sidebar.

## Table views

Each table tab has three views, switched in its footer:

- **Data:** the rows, 50 per page. Use the arrows in the footer to change page, and the number between them to pick another page size. The footer shows the total row count.
- **Structure:** each column with its type, whether it allows NULL, its default and whether it's a key. For MongoDB, QueryDB samples up to 100 documents and lists each field, the types seen and how many documents have it.
- **Indexes:** the table's indexes.

Values are shown exactly as the database formats them, including dates, UUIDs, JSON and arrays. MongoDB documents appear as rows, with top-level fields as columns and nested objects shown as JSON.

## Change data and structure

The footer button changes with the view:

- **Data → Add row** (MongoDB: **Add document**)
- **Structure → Add column**, and **Drop table** on the right
- **Indexes → Add index**

Each dialog shows the exact statement it will run before you confirm. To drop a table, view or collection you must type its name first.

To create a table, click **New table** (⇧⌘N), add columns with their types, and mark which allow NULL and which form the primary key.

### Edit a cell

In a table's **Data** view, double-click a cell and change the value. Press **Enter** to see the `UPDATE` statement under the grid, then **Enter** again (or **Save**) to run it. **Esc** cancels, and **Set NULL** empties the value. Long or multi-line values open in a dialog instead. The table needs a primary key. Views and MongoDB collections can't be edited this way.

## Switch databases

Click the database button (⌘D) to list the databases on the server. Type to filter, use ↑/↓ and **Enter**, or ⌘1 to ⌘9. Your saved connection isn't changed.

To create a database, press ⌘N in that list, or type a name and choose **Create**. (MongoDB creates a database the first time you write to it.)

## Switch connections

Click the connections button (⌘P) to jump to another saved connection. Connections you've opened stay connected in the background, so switching back is instant. Disconnect one from the same list.

## Read-only mode

The lock button protects you from accidental changes:

- **Amber, closed lock:** read-only. The database itself refuses writes, and the buttons that change data or structure are disabled.
- **Grey, open lock:** editable.
- **Red, open lock:** editable, and the connection is tagged `PROD`. Be careful.

Click the lock (⇧⌘L) to switch. Read-only is enforced by the server for PostgreSQL and MySQL, by opening the file read-only for SQLite, and by QueryDB refusing write commands for MongoDB.

## Connection details

Click the connection bar (⌘I) to see the server version and TLS, the database size, server uptime and number of tables, and the address (with a copy button), database, schema and user.

## Transactions

Each open database uses a single connection, so `BEGIN`, `COMMIT` and `SET` carry across runs, like in `psql`. While a long query runs, other requests wait for it.

Next: [queries](queries.md).
