<script lang="ts">
  // The workspace: a full-width toolbar (traffic lights, connection / database / new query, the path bar, lock / refresh /
  // history / theme) over two panels:
  // the sidebar (find + objects), the sheet (tabs, then the active pane) and, when open, the history panel.
  // The path bar says where you are: type › TLS › name › database › open tab (tags at the right end), tinted with the connection's first tag colour
  // (PROD reads red at a glance); it opens the connection details. Connection, database and new query are icons on
  // the left; the schema is picked at the top of the sidebar. The window has no title bar
  // (core/tauri.conf.json: titleBarStyle Overlay), so the toolbar's empty space and the gaps drag the window.
  // Its state and actions live in lib/workspace.svelte.ts (`ws`); the components in components/workspace/ read it directly.
  import { isMac, keys, mod } from '../lib/platform';
  import type { Conn } from '../lib/api';
  import { fileName, isFile, tagColor } from '../lib/kinds';
  import { ai } from '../lib/ai.svelte';
  import { assistant } from '../lib/prefs.svelte';
  import AiPanel from '../components/workspace/AiPanel.svelte';
  import { RO, tabLabel, ws } from '../lib/workspace.svelte';
  import Badge from '../components/shared/Badge.svelte';
  import SettingsButton from '../components/shared/SettingsButton.svelte';
  import Icon from '../components/icons/Icon.svelte';
  import ConnectionsDialog from '../components/workspace/ConnectionsDialog.svelte';
  import DatabaseDialog from '../components/workspace/DatabaseDialog.svelte';
  import DropDialog from '../components/workspace/DropDialog.svelte';
  import TruncateDialog from '../components/workspace/TruncateDialog.svelte';
  import EmptyState from '../components/workspace/EmptyState.svelte';
  import HistoryPanel from '../components/workspace/HistoryPanel.svelte';
  import InfoDialog from '../components/workspace/InfoDialog.svelte';
  import LockSwitch from '../components/workspace/LockSwitch.svelte';
  import DbDiagram from '../components/workspace/DbDiagram.svelte';
  import NewTablePane from '../components/workspace/NewTablePane.svelte';
  import QueryEditor from '../components/workspace/QueryEditor.svelte';
  import ResizeHandle from '../components/workspace/ResizeHandle.svelte';
  import Sidebar from '../components/workspace/Sidebar.svelte';
  import TablePane from '../components/workspace/TablePane.svelte';
  import TabBar from '../components/workspace/TabBar.svelte';

  let { conn, all, openIds, onopen, onclose, onnew, onhome }: {
    conn: Conn;
    all: Conn[]; // every saved connection, for the Connections dialog
    openIds: string[]; // the open ones (this one included)
    onopen: (id: string) => Promise<void>; // opens / switches to a connection (remounts this page); throws on failure
    onclose: (id: string) => Promise<void>; // disconnects one
    onnew: () => void;
    onhome: () => void; // the home screen; App disconnects every open connection
  } = $props();

  // svelte-ignore state_referenced_locally
  ws.open(conn); // App remounts this page for each connection

  const tint = $derived(conn.tags.length ? tagColor(conn.tags[0]) : 'var(--text-3)');
  const sqlite = $derived(isFile(conn.driver)); // a local file
  // Path bar parts: type (with version) › TLS › name › database › the open tab. Unknown ones are left out; the tags sit at the right end.
  const here = $derived(ws.active ? tabLabel(ws.active, ws.noun) : null);
  const tls = $derived(
    sqlite ? 'Local file'
      : ws.info?.tls && ws.info.tls !== 'off' ? ws.info.tls
      : conn.srv ? 'TLS'
      : null,
  );
  const db = $derived(sqlite ? fileName(conn.database) : ws.dbName);
  const parts = $derived(
    [
      `${conn.kind || conn.driver}${ws.info?.version ? ` ${ws.info.version.split(' ')[0]}` : ''}`,
      tls,
      conn.name,
      db,
      here,
    ].filter((p): p is string => !!p),
  );
  const address = $derived([...parts, ...conn.tags].join(', '));

  let sideHidden = $state(localStorage.getItem('querydb.sidebar') === 'hidden');
  // Keep the query tabs saved as they change (ws.saveQueries reads the tabs and their text, so this re-runs on each edit).
  $effect(() => {
    ws.tabs.forEach((t) => t.type === 'query' && t.sql);
    ws.tab;
    const wait = setTimeout(() => ws.saveQueries(), 600);
    return () => clearTimeout(wait);
  });
  $effect(() => localStorage.setItem('querydb.sidebar', sideHidden ? 'hidden' : 'shown'));
  $effect(() => localStorage.setItem('querydb.history', ws.histOpen ? 'open' : 'closed'));
  let connsOpen = $state(false); // the Connections dialog

  // History and AI share the right-hand side: opening one closes the other.
  function toggleHistory() {
    ws.histOpen = !ws.histOpen;
    if (ws.histOpen) ai.open = false;
  }
  function toggleAi() {
    if (!assistant.on) return;
    ai.open = !ai.open;
    if (ai.open) ws.histOpen = false;
  }
  $effect(() => { if (!assistant.on) ai.open = false; });
  $effect(() => { if (ai.open) ws.histOpen = false; }); // "Fix with AI" opens it too
  const chatOnly = $derived(ai.open && ai.full);
  $effect(() => { ws.tab; ai.full = false; }); // opening or switching a tab has to show it

  // Toolbar shortcuts: the tooltips show them. ⇧ variants are matched first; dialogs keep their keys to themselves.
  const shortcuts: Record<string, () => void> = {
    k: () => { sideHidden = false; ws.findTick++; }, // find a table
    '\\': () => (sideHidden = !sideHidden),
    t: () => ws.newQuery(),
    p: () => (connsOpen = true),
    d: () => ws.dbs.all.length && (ws.pickingDb = true),
    i: () => (ws.showInfo = true),
    r: () => ws.refresh(),
    y: toggleHistory,
    j: toggleAi,
    '⇧h': () => onhome(),
    '⇧l': () => ws.toggleLock(),
    '⇧n': () => !ws.readOnly && ws.newTable(),
    e: () => !ws.mongo && ws.openDiagram(), // E for entity-relationship
  };
  function onkeydown(e: KeyboardEvent) {
    if (!mod(e) || e.altKey || (isMac && e.ctrlKey) || document.querySelector('dialog[open]')) return;
    const f = shortcuts[(e.shiftKey ? '⇧' : '') + e.key.toLowerCase()];
    if (!f) return;
    e.preventDefault();
    if (f !== toggleAi) ai.full = false; // the others act on what full screen hides
    f();
  }
</script>

<svelte:window {onkeydown} />

<div class="ws" data-tauri-drag-region>
  <header class="top" data-tauri-drag-region>
    <div class="group">
      <button class="ghost" aria-pressed={!sideHidden} onclick={() => { ai.full = false; sideHidden = !sideHidden; }} aria-label="Sidebar" data-tip-pos="start" data-tip={keys(`${sideHidden ? 'Show' : 'Hide'} sidebar  ⌘\\`)}><Icon name="sidebar" size={16} /></button>
      <button class="ghost" onclick={onhome} aria-label="Home" data-tip={keys('Home  ⇧⌘H')}><Icon name="home" size={16} /></button>
      <button class="ghost" class:on={connsOpen} aria-haspopup="dialog" aria-label="Connections" data-tip={keys('Connections  ⌘P')} onclick={() => (connsOpen = true)}><Icon name="plug" size={16} /></button>
    </div>
    <div class="group">
      <LockSwitch />
      <button class="ghost" disabled={!ws.dbs.all.length} onclick={() => (ws.pickingDb = true)} aria-label="Open database" data-tip={ws.dbs.all.length ? keys('Open database  ⌘D') : 'No other databases'}><Icon name="database" size={16} /></button>
      <button class="ghost" onclick={ws.newQuery} aria-label="New query" data-tip={keys('New query  ⌘T')}><Icon name="queryAdd" size={16} /></button>
    </div>

    <!-- Where you are: type › TLS › name › database › open tab, then the tags at the right. Click for the connection details. -->
    <button class="path" style:--t={tint} onclick={() => (ws.showInfo = true)} aria-label="{address}. Connection details" data-tip={keys('Connection details  ⌘I')}>
      <span class="progress" class:on={ws.pending > 0} role="progressbar" aria-label="Loading" aria-hidden={ws.pending === 0}></span>
      <Badge kind={conn.kind} />
      {#if ws.status}
        <span class="status" role="status">{ws.status}</span>
      {:else}
        {#each parts as p, i (i)}
          {#if i}<i aria-hidden="true">›</i>{/if}
          <span class:strong={!!(db || here) && i === parts.length - 1}>{p}</span>
        {/each}
      {/if}
      {#each conn.tags as t, i (t)}<b class="tag" class:first={i === 0} style:--t={tagColor(t)}>{t}</b>{/each}
      <span class="info" class:first={!conn.tags.length} aria-hidden="true"><Icon name="info" size={15} /></span>
    </button>

    <div class="group">
      <button class="ghost" disabled={ws.readOnly || ws.browse} onclick={ws.newTable} aria-label="New {ws.noun}" data-tip={ws.browse ? (ws.graph ? 'Create nodes with Cypher in a query' : 'Create indexes with a request in a query') : ws.readOnly ? RO : keys(`New ${ws.noun}  ⇧⌘N`)} data-tip-pos="end"><Icon name="tableAdd" size={16} /></button>
      <button class="ghost" class:on={!!ws.curD} disabled={ws.mongo} onclick={ws.openDiagram} aria-label="Database diagram" data-tip={ws.mongo ? 'No diagram: MongoDB has no foreign keys' : keys('Database diagram  ⌘E')} data-tip-pos="end"><Icon name="diagram" size={16} /></button>
      <button class="ghost" onclick={ws.refresh} aria-label="Refresh" aria-busy={ws.pending > 0} data-tip={keys('Refresh tables and data  ⌘R')} data-tip-pos="end"><Icon name="refresh" size={16} class={ws.pending > 0 ? 'spin' : ''} /></button>
      <button class="ghost" class:on={ws.histOpen} aria-expanded={ws.histOpen} aria-controls="hist-panel" aria-label="Query history" data-tip={keys('Query history  ⌘Y')} data-tip-pos="end"
        onclick={toggleHistory}><Icon name="history" size={16} /></button>
    </div>
    {#if assistant.on}
    <div class="group solo">
      <button class="ghost" class:on={ai.open} aria-expanded={ai.open} aria-controls="ai-panel" aria-label="AI Agent" data-tip={keys('AI Agent  ⌘J')} data-tip-pos="end" onclick={toggleAi}><Icon name="sparkles" size={16} /></button>
    </div>
    {/if}
    <div class="group solo">
      <SettingsButton />
    </div>
  </header>

  <div class="body">
    {#if !sideHidden}
      <aside class="side" hidden={chatOnly}><Sidebar /></aside>
      {#if !chatOnly}<ResizeHandle side="left" key="querydb.sidebarWidth" label="Sidebar width" min={200} max={480} />{/if}
    {/if}

    <main class="sheet" hidden={chatOnly}>
      {#if ws.tabs.length}<header class="bar"><TabBar /></header>{/if}
      <div class="stage">
        {#if ws.curT}
          {#key ws.curT.id}<TablePane />{/key}
        {:else if ws.cur}
          {#key ws.cur.id}<QueryEditor />{/key}
        {:else if ws.curC}
          {#key ws.curC.id}<NewTablePane />{/key}
        {:else if ws.curD}
          {#key ws.curD.id}<DbDiagram />{/key}
        {:else}
          <EmptyState />
        {/if}
      </div>
    </main>
    {#if ws.histOpen}
      <ResizeHandle side="right" key="querydb.historyWidth" label="History width" min={240} max={560} />
      <HistoryPanel />
    {:else if ai.open}
      {#if !ai.full}<ResizeHandle side="right" key="querydb.aiWidth" label="AI Agent width" min={320} max={720} />{/if}
      <AiPanel />
    {/if}
  </div>
</div>

{#if ws.showInfo}<InfoDialog />{/if}
{#if connsOpen}
  <ConnectionsDialog {all} {openIds} {onopen} ondisconnect={onclose} {onnew} onclose={() => (connsOpen = false)} />
{/if}
{#if ws.pickingDb}<DatabaseDialog onclose={() => (ws.pickingDb = false)} />{/if}


{#if ws.truncating}
  {@const d = ws.truncating}
  <TruncateDialog driver={conn.driver} kind={d.kind} name={d.name} onclose={() => (ws.truncating = null)} ondone={() => ws.truncated(d.name)} />
{/if}

{#if ws.dropping}
  {@const d = ws.dropping}
  <DropDialog driver={conn.driver} kind={d.kind} name={d.name} onclose={() => (ws.dropping = null)} ondone={() => ws.dropped(d.name)} />
{/if}

<style>
  .ws { --gap: 8px; flex: 1; min-width: 0; display: flex; flex-direction: column; background: var(--sunken); }
  /* z-index: its tooltips and menus draw over the panels below (WebKit can lift the clipped, scrolling sidebar above them otherwise). */
  .top { position: relative; z-index: 10; flex: none; display: flex; align-items: center; gap: 8px; height: calc(var(--gap) + 30px); padding: var(--gap) 10px 0; }

  /* Icon groups: white pills on the window surface. */
  /* Every pill in the toolbar (icon groups and the path bar) is exactly --bar tall. */
  .top { --bar: 30px; --edge: color-mix(in srgb, var(--text-3) 28%, var(--border)); } /* one border strength for all pills, so they read the same height */
  .group { flex: none; display: flex; align-items: center; gap: 1px; height: var(--bar); padding: 2px; border: 1px solid var(--edge); border-radius: 999px; background: var(--surface); box-shadow: 0 1px 1px rgba(0, 0, 0, 0.03); }
  /* Pills: sidebar, connection | lock, database, new query | new table, diagram, refresh, history | AI | theme. */
  .ghost { flex: none; display: grid; place-items: center; width: 28px; height: 28px; border: 0; border-radius: 999px; background: none; color: var(--text-2); cursor: pointer; }
  .ghost:hover, .ghost.on { background: var(--hover); color: var(--text); }

  /* A pill with one button is a circle: the button fills it inside the border. */
  .group.solo { width: var(--bar); padding: 0; justify-content: center; }
  .ghost:disabled { opacity: 0.35; cursor: default; }
  .ghost:disabled:hover { background: none; color: var(--text-2); }

  /* Path bar: tinted with the connection's tag colour (--t). */
  .path {
    flex: 1; min-width: 0; display: flex; align-items: center; gap: 7px; height: var(--bar); padding: 0 6px;
    border: 1px solid color-mix(in srgb, var(--t) 22%, var(--edge)); border-radius: 999px;
    background: color-mix(in srgb, var(--t) 8%, var(--surface)); color: var(--text-2); cursor: pointer;
    font: 12.5px "SF Mono", ui-monospace, Menlo, monospace; white-space: nowrap; overflow: hidden; position: relative;
  }
  /* Loading: the whole bar fills, Safari-style: a soft accent band sweeps through it behind the text,
     clipped by its rounded ends. Same timing as the shared .progress (app.css): fades in after 150ms. */
  .path .progress { inset: 0; z-index: 0; height: auto; }
  .path .progress::before {
    left: -60%; width: 60%; border-radius: 0;
    background: linear-gradient(90deg, transparent, color-mix(in srgb, var(--accent) 34%, transparent) 40%, color-mix(in srgb, var(--accent) 34%, transparent) 60%, transparent);
  }
  .path .progress.on::before { animation-duration: 1.4s; }
  .path > :not(.progress) { position: relative; z-index: 1; } /* text and logo stay above the fill */
  @media (prefers-reduced-motion: reduce) {
    .path .progress::before { left: 0; width: 100%; background: color-mix(in srgb, var(--accent) 20%, transparent); }
  }
  .path:hover { background: color-mix(in srgb, var(--t) 12%, var(--surface)); }
  .path :global(.badge) { width: 22px; height: 22px; border-radius: 999px; font-size: 8.5px; }
  .path i { flex: none; font-style: normal; font-size: 15px; font-weight: 600; line-height: 1; color: color-mix(in srgb, var(--t) 45%, var(--text-2)); }
  .path span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .path span:not(.strong) { flex: none; }
  .path .strong { color: var(--text); font-weight: 700; }
  .path .status { font-style: italic; }
  .path .tag { flex: none; padding: 2px 8px; font-family: -apple-system, system-ui, sans-serif; }
  .path .tag.first, .path .info.first { margin-left: auto; }
  .path .info { flex: none; display: grid; place-items: center; width: 24px; height: 24px; margin-right: 2px; border-radius: 999px; color: var(--text-3); }
  .path:hover .info { color: var(--text); background: color-mix(in srgb, var(--t) 14%, transparent); }


  /* Body: sidebar + sheet, 8px apart. */
  .body { flex: 1; min-height: 0; display: flex; gap: var(--gap); padding: var(--gap); }
  .side {
    --panel: var(--surface); /* Sidebar's sticky headings paint this too */
    flex: 0 0 240px; max-width: 40%; min-width: 0; min-height: 0; display: flex; flex-direction: column; overflow: hidden; /* only its list scrolls */
    border: 1px solid var(--border); border-radius: 18px; background: var(--panel); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.03);
  }
  .sheet {
    flex: 1; min-width: 0; display: flex; flex-direction: column; overflow: hidden;
    border: 1px solid var(--border); border-radius: 18px; background: var(--surface);
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04), 0 8px 24px -12px rgba(0, 0, 0, 0.08);
  }
  /* Tab bar: sunken, with its bottom line painted as a background so the active tab (a child) covers it and joins the stage. */
  .bar {
    flex: none; display: flex; align-items: stretch; height: 38px; padding: 0 6px 0 0;
    background: linear-gradient(var(--border), var(--border)) bottom / 100% 1px no-repeat, var(--sunken);
  }
  .stage { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; }
  @media (max-width: 1100px) { .side { flex-basis: 212px; } }
  @media (min-width: 1440px) { .side { flex-basis: 288px; } }
</style>
