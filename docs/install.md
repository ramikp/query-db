# Install

[← User guide](index.md)

## Requirements

- macOS 12 or later, on Apple Silicon or Intel.
- Windows 10 or later, on x64 or arm64.
- Linux on x64 or arm64.

## Download

Go to the [Releases page](https://github.com/ramikp/query-db/releases) and download the latest file for your system:

| System | File |
|---|---|
| macOS, Apple Silicon (M1 or later) | `QueryDB_<version>_aarch64.dmg` |
| macOS, Intel | `QueryDB_<version>_x64.dmg` |
| Windows, x64 | `QueryDB_<version>_x64-setup.exe` |
| Windows, arm64 | `QueryDB_<version>_arm64-setup.exe` |
| Linux, x64 | `.AppImage`, `.deb` or `.rpm` (`amd64` / `x86_64`) |
| Linux, arm64 | `.AppImage`, `.deb` or `.rpm` (`arm64` / `aarch64`) |

## macOS

Open the DMG and drag **QueryDB** into **Applications**.

### First launch

Release builds aren't signed with an Apple Developer ID yet, so the first launch shows *"Apple could not verify “QueryDB” is free of malware…"*:

1. Open **QueryDB** from **Applications**, then click **Done** (not **Move to Trash**).
2. Open **System Settings → Privacy & Security**, scroll to the message about QueryDB and click **Open Anyway**.
3. Confirm with **Open Anyway** and enter your password if asked.

You only need to do this once. After that, QueryDB opens normally.

On macOS 14 or earlier you can instead right-click (or Control-click) **QueryDB**, choose **Open**, then click **Open**.

## Windows

Run the `-setup.exe`. The installer is code-signed through [SignPath Foundation](https://signpath.org/), so Windows shows the publisher name. A new certificate still has to build reputation, so SmartScreen may warn for a while. Download only from the project's releases page.

1. In Edge, when it says the file *isn't commonly downloaded*, open **…** next to the download, click **Keep**, then **Show more → Keep anyway**.
2. If *"Windows protected your PC"* appears, click **More info → Run anyway**.

## Linux

- **AppImage:** `chmod +x QueryDB_*.AppImage`, then run it.
- **Debian / Ubuntu:** `sudo apt install ./QueryDB_*.deb`
- **Fedora / RHEL:** `sudo dnf install ./QueryDB-*.rpm`

## Light and dark mode

The theme button (bottom of the Welcome screen, top right of the workspace) cycles between **System**, **Light** and **Dark**. Your choice is remembered. *System* follows your macOS appearance.

Next: [add your first connection](connections.md).
