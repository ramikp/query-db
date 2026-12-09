# Connections

[← User guide](index.md)

QueryDB opens on the **Welcome** screen: a search box over your saved connections, with your most recent ones listed below it.

## Add a connection

### From a URL (fastest)

Paste a connection URL into the search box on the Welcome screen, for example:

```
postgres://user:password@db.example.com:5432/shop
mysql://root@localhost:3306/app
mongodb+srv://user:password@cluster0.ab1cd.mongodb.net/test
```

The connection dialog opens with every field filled in, including the password if the URL has one. QueryDB also recognises the service from the host name (Supabase, Neon, Atlas and so on).

QueryDB reads URLs that start with `postgres://`, `mysql://`, `mariadb://`, `mongodb://`, `mongodb+srv://`, `neo4j://`, `neo4j+s://` or `bolt://`, and SQLite, CSV, TSV or Parquet file paths.

### Step by step

1. Click **New connection** (⌘N).
2. Choose a database. Search, or filter by category. Planned databases are listed under *Coming soon* and can't be connected to yet.
3. Fill in the connection dialog:
   - **Connection string** (optional): paste one to fill in the fields below.
   - **Name**: what the connection is called in your list.
   - **Tags**: labels such as `LOCAL` or `PROD`. Click a tag to turn it on or off, or add your own.
   - **Host** and **Port**: the port defaults to the database's usual one.
   - **User** and **Password**.
   - **Database**: optional for SQL databases. For MongoDB, the database to browse (default `test`).
4. Click **Test** to check it works. QueryDB shows how fast the server responded.
5. Click **Connect** to save and open it, or **Save** to keep it for later.

### Neo4j

Pick **Neo4j**, enter the host, port (7687), user and password, and tick **TLS** for hosted services such as Aura. The database is `neo4j` unless you name another.

The sidebar lists node labels and relationship types; open one to see its nodes or relationships. Query tabs run Cypher, one statement at a time. Changing data is done with Cypher: there are no grid edits or table forms. The diagram shows each label with its properties and a line for each relationship to another label, found from up to 1,000 relationships of each type. On a read-only connection, changes are refused. Indexes need Neo4j 5.

### CSV and Parquet files

Click **Open** on the Welcome screen. Choose **File…** (⌘O) to pick a `.csv`, `.tsv` or `.parquet` file, or **Folder…** to open every such file in a folder (subfolders are skipped). Each file is a table named after it, which you can browse, join and query with SQLite's SQL. If one file can't be read, the folder doesn't open and the error names the file.

Files declare no foreign keys, so the diagram's links are guessed from names: `orders.user_id` links to `users.id` when those ids are unique and every `user_id` value is among them. The first CSV row is the header and an empty field is NULL.

The data is read-only. Files are loaded into memory each time you open them, so very large files take a while.

### SQLite files

Click **Open** on the Welcome screen, choose **File…** (or press ⌘O) and pick the file. Or create a SQLite connection and type the file path (an absolute path, or one starting with `~/`).

### MongoDB Atlas

Tick **Use DNS seed list (mongodb+srv://)** in the connection dialog, then enter the cluster host (for example `cluster0.ab1cd.mongodb.net`). There's no port in this mode. Pasting a `mongodb+srv://` URL ticks it for you.

## Find and open a connection

- Type in the search box to look through all saved connections by name, host, database or tag.
- Switch between **Recent** and **All** on the right of the search box. On **All**, click a tag to show only connections with that tag.
- Use ↑ and ↓ to move, and **Enter** to open. ⌘1 to ⌘9 open the first nine in the list.
- A green dot means the connection is still open in the background.

## Tags and PROD

Tags are colour-coded labels. They appear in your list, and in the workspace header while you're connected.

The `PROD` tag is special: when a PROD connection is editable, the lock button in the workspace turns red as a warning. See [read-only mode](workspace.md#read-only-mode).

## Edit or delete a connection

Hover over a connection on the Welcome screen and click the pencil. Leave **Password** empty to keep the stored one.

To delete, click **Delete**, then **Click again to delete**.

## Where your connections are stored

- Passwords are kept in the **macOS Keychain** (service name `QueryDB`), never in plain files.
- The rest of each connection is saved in `~/Library/Application Support/com.ramik.querydb/connections.json`.

Next: [the workspace](workspace.md).
