# Queries

[← User guide](index.md)

Press ⌘T (or click **New query**) to open a query tab.

## Run a query

Type SQL in the editor and press **⌘↵** (or click **Run Current**).

- With text selected, only the selection runs.
- Otherwise, the statement under the cursor runs. You can keep many statements in one tab and run them one at a time.
- In a script with several result sets, the last one is shown.

The footer shows how many rows came back (or were affected) and how long it took. The status bar shows the cursor's line and column.

## Row limit

The **rows** menu in the status bar sets how many rows a query brings back: 100, 500, 1,000, 5,000 or all. The footer tells you when there were more, for example *first 100 of 52,310 rows*. Your choice is remembered.

## Export to CSV

Click **Export CSV** in the footer to save the results on screen as a CSV file.

## MongoDB queries

For MongoDB, the editor takes a database command as JSON, and the whole editor runs:

```json
{ "find": "users", "filter": { "plan": "pro" }, "limit": 50 }
```

```json
{ "aggregate": "orders", "pipeline": [ { "$group": { "_id": "$status", "n": { "$sum": 1 } } } ], "cursor": {} }
```

## History and saved queries

Press ⌘Y (or click the history button) to open the history panel. It stays open while you work.

- **History** lists every query you've run on this connection, grouped by day, with the time and duration.
- Click a query to reopen it in a query tab.
- Click the star to keep it under **Saved**.
- Search either list from the box at the top. **Clear** empties the history (saved queries are kept).

History and saved queries are stored on your Mac, separately for each connection.
