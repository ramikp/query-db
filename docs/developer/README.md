# QueryDB developer docs

[← User guide](../index.md)

QueryDB is a desktop database client built with Tauri 2 (Rust + Tokio + sqlx) and Svelte 5 (TypeScript, Vite, Bun).

Quick start:

```sh
bun install
bun tauri dev
```

Read in order:

| # | Doc | What's in it |
|---|---|---|
| 1 | [PRD](1.PRD.md) | Who it's for, what it does, what's in and out of scope |
| 2 | [Architecture](2.ARCHITECTURE.md) | Tech stack, project layout, Rust commands, data flow |
| 3 | [Design](3.DESIGN.md) | UI structure, theming, dialogs, platform differences |
| 4 | [Rules](4.RULES.md) | Coding conventions and the rules every change follows |
| 5 | [Decisions](5.DECISIONS.md) | Why things are the way they are |
| 6 | [Security](6.SECURITY.md) | Secrets, read-only mode, the webview, reporting issues |
| 8 | [Operations](8.OPERATIONS.md) | Setup, tests, building, releasing, docs site |
| 9 | [Memory](9.MEMORY.md) | Project history and gotchas, for new contributors and AI agents |
