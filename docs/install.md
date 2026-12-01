# Install

[← User guide](index.md)

## Requirements

- macOS 12 or later, on Apple Silicon or Intel.

## Download

1. Go to the [Releases page](https://github.com/ramikp/query-db/releases) and download the latest `QueryDB_<version>_universal.dmg`.
2. Open the DMG and drag **QueryDB** into **Applications**.

## First launch

Release builds aren't signed with an Apple Developer ID yet, so the first launch shows *"Apple could not verify “QueryDB” is free of malware…"*:

1. Open **QueryDB** from **Applications**, then click **Done** (not **Move to Trash**).
2. Open **System Settings → Privacy & Security**, scroll to the message about QueryDB and click **Open Anyway**.
3. Confirm with **Open Anyway** and enter your password if asked.

You only need to do this once. After that, QueryDB opens normally.

On macOS 14 or earlier you can instead right-click (or Control-click) **QueryDB**, choose **Open**, then click **Open**.

## Windows warnings

The Windows installer isn't code-signed yet, so the browser and Windows warn about it. Download it only from the project's releases page.

1. In Edge, when it says the file *isn't commonly downloaded*, open **…** next to the download, click **Keep**, then **Show more → Keep anyway**.
2. Run the `-setup.exe`. If *"Windows protected your PC"* appears, click **More info → Run anyway**.

## Light and dark mode

The theme button (bottom of the Welcome screen, top right of the workspace) cycles between **System**, **Light** and **Dark**. Your choice is remembered. *System* follows your macOS appearance.

Next: [add your first connection](connections.md).
