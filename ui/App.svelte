<script lang="ts">
  import { mod } from './lib/platform';
  import { fade } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import { open as openDialog } from '@tauri-apps/plugin-dialog';
  import { getCurrentWindow, LogicalSize } from '@tauri-apps/api/window';
  import { api, errMsg, isDesktop, DESKTOP_ONLY, type Conn } from './lib/api';
  import { fileTitle, fileKind, fileName, isFile, kindOf, repairedName, type Prefill } from './lib/kinds';
  import Welcome from './pages/Welcome.svelte';
  import DatabasePicker from './pages/DatabasePicker.svelte';
  import ConnectionDialog from './components/connections/ConnectionDialog.svelte';
  import Workspace from './pages/Workspace.svelte';
  import { ws } from './lib/workspace.svelte';
  import { storeChats } from './lib/ai-chats';
  import { initStore } from './lib/store';
  import Settings from './components/shared/Settings.svelte';
  import { general } from './lib/prefs.svelte';
  import { openSettings, settings } from './lib/settings.svelte';

  // Pages: home (Welcome: every saved connection) → workspace.
  // New connection is a two-step modal over whichever page is showing: the picker, then the details dialog.
  type Screen = 'home' | 'main';
  let screen = $state<Screen>('home');
  let conns = $state<Conn[]>([]);
  // every folder in use, parents included ("A/B" gives "A" and "A/B"), for the dialog's Folder suggestions
  const folders = $derived([...new Set(conns.flatMap((c) => (c.folder ?? '').split('/').map((s) => s.trim()).filter(Boolean).map((_, i, a) => a.slice(0, i + 1).join('/'))))].sort());
  let loaded = $state(false);
  let error = $state('');
  let dialog = $state<{ conn: Conn | null; kind?: string; prefill?: Prefill } | null>(null);
  let picking = $state(false); // step 1 of a new connection
  let active = $state<Conn | null>(null);
  let openIds = $state<string[]>([]); // connections the core holds open, in the order they were opened

  // Requests in flight (connection list, connecting, saving a file's connection): the progress line at the top of the window.
  let pending = $state(0);
  async function track<T>(p: Promise<T>): Promise<T> {
    pending++;
    try {
      return await p;
    } finally {
      pending--;
    }
  }

  let restored = false;
  async function reload() {
    try {
      conns = await track(api.listConnections());
    } catch (e) {
      error = errMsg(e);
    }
    loaded = true;
    if (!restored) {
      restored = true;
      const last = general.reopenLast ? [...conns].filter((c) => c.last_used).sort((a, b) => +(b.last_used! > a.last_used!) - +(b.last_used! < a.last_used!))[0] : null;
      if (last) open(last.id).catch(() => {}); // fails quietly: the welcome screen is already showing
    }
  }

  /** Renames a SQLite connection that an older "Open file" named after its whole Windows path. Best effort: opening goes on if it fails. */
  async function repairName(id: string) {
    const c = conns.find((x) => x.id === id);
    const name = c && repairedName(c);
    if (!c || !name) return;
    try {
      await track(api.saveConnection({ ...c, name }, null)); // null keeps the stored password
      await reload();
    } catch {
      // keep the old name
    }
  }

  /** Throws on failure so the caller can show the error where the user is looking. */
  let opening = false; // one connection at a time, whichever page the click came from
  async function open(id: string) {
    if (opening) return;
    opening = true;
    document.body.style.cursor = 'progress';
    const from = screen;
    const wasOpen = openIds.includes(id);
    try {
      await repairName(id);
      const c = await track(api.openConnection(id));
      await track(initStore()); // the workspace shows saved history and chats
      // You went elsewhere while it was connecting: stay there, and drop the connection if this click opened it.
      if (screen !== from) {
        if (!wasOpen) await api.closeConnection(id).catch(() => {});
        return;
      }
      active = c;
      if (!wasOpen) openIds.push(id);
      error = '';
      screen = 'main';
    } finally {
      document.body.style.cursor = '';
      opening = false;
    }
  }
  const openHere = (id: string) => open(id).catch((e) => { error = `Could not connect: ${errMsg(e)}`; });

  /** Disconnects one open connection. Closing the one on screen moves to the last other open one, or home. */
  async function closeConn(id: string) {
    await track(api.closeConnection(id)).catch(() => {}); // ponytail: gone either way from our side
    openIds = openIds.filter((x) => x !== id);
    ws.forget(id);
    if (screen === 'main' && active?.id === id) {
      const next = openIds.at(-1);
      if (next) await openHere(next);
      else go('home');
    }
  }

  /** Deletes a saved connection (and its AI chats), closing it first if it is open. */
  async function remove(c: Conn) {
    try {
      if (openIds.includes(c.id)) await closeConn(c.id);
      await api.deleteConnection(c.id);
      storeChats(c.id, []);
      await reload();
    } catch (e) {
      error = errMsg(e);
    }
  }

  /** Leaving the workspace (Home): disconnect everything, so nothing stays open behind the welcome screen. */
  function leaveWorkspace() {
    const ids = openIds;
    openIds = [];
    ids.forEach((id) => ws.forget(id));
    go('home');
    Promise.all(ids.map((id) => api.closeConnection(id).catch(() => {}))); // ponytail: gone either way from our side
  }

  /** Details dialog over the current page: edit a connection, or a new one from the picker / a pasted URL. */
  function edit(conn: Conn | null, kind?: string, prefill?: Prefill) {
    dialog = { conn, kind, prefill }; // a new object each time, so {#key} remounts the dialog
  }

  /** New connection: the database picker; choosing one opens the dialog. */
  function newConnection() {
    dialog = null;
    picking = true;
  }

  function go(to: Screen) {
    error = '';
    screen = to;
    reload();
  }

  /** ⌘O / "Open file": pick a SQLite, CSV or Parquet file (or, with `directory`, a folder of data files),
   *  reuse its saved connection or create one, and open it. */
  async function openFile(directory = false) {
    if (!isDesktop) return void (error = DESKTOP_ONLY);
    let path: string | null;
    try {
      path = (await openDialog({
        multiple: false,
        directory,
        title: directory ? 'Open a folder of CSV or Parquet files' : 'Open a database or data file',
        filters: [{ name: 'SQLite, DuckDB, CSV or Parquet', extensions: ['sqlite', 'sqlite3', 'db', 'db3', 's3db', 'duckdb', 'ddb', 'csv', 'tsv', 'parquet'] }],
      })) as string | null;
    } catch (e) {
      error = `Could not open the file picker: ${errMsg(e)}`;
      return;
    }
    if (!path) return; // cancelled
    try {
      let c = conns.find((x) => isFile(x.driver) && x.database === path);
      c ??= await track(api.saveConnection(
        { id: '', name: directory ? fileName(path) : fileTitle(path), driver: kindOf(directory ? 'CSV / Parquet files' : fileKind(path)).driver ?? 'sqlite', kind: directory ? 'CSV / Parquet files' : fileKind(path), tags: ['LOCAL'], host: '', port: '', user: '', database: path },
        null,
      ));
      await reload();
      await open(c.id);
    } catch (e) {
      error = `Could not open ${path}: ${errMsg(e)}`;
    }
  }

  // The window opens maximized (see the show() below); this only sets how small it can get.
  const MIN: [number, number] = [900, 600];
  let settled = $state(false);
  const veiled = $derived(isDesktop && !settled);
  $effect(() => {
    if (!isDesktop || settled) return;
    getCurrentWindow().setMinSize(new LogicalSize(...MIN)).catch(() => {}).finally(() => (settled = true));
  });

  // Native title bar text: "QueryDB - name (path or host / database)" while a connection is open.
  $effect(() => {
    if (!isDesktop) return;
    const c = screen === 'main' ? active : null;
    const where = c && (isFile(c.driver) ? c.database : `${c.host || 'localhost'}${c.database ? ` / ${c.database}` : ''}`);
    getCurrentWindow().setTitle(c ? `QueryDB - ${c.name} (${where})` : 'QueryDB').catch(() => {});
  });

  // Start-up: the window stays hidden (tauri.conf.json) until the start screen has painted at its first size, so there is
  // no blank frame; then the loading state is held for a moment so it is actually seen.
  let booting = $state(isDesktop);
  let shown = false;
  $effect(() => {
    if (!isDesktop || shown || !settled) return;
    shown = true;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      // maximize again once visible: sizing the hidden window can drop the state set in tauri.conf.json
      getCurrentWindow().show().then(() => getCurrentWindow().maximize()).catch(() => {});
      setTimeout(() => (booting = false), 1300);
    }));
  });

  // ⌘N new connection, ⌘O open a file — from anywhere
  function onkeydown(ev: KeyboardEvent) {
    if (!mod(ev)) return;
    const k = ev.key.toLowerCase();
    if (k === 'n' && !ev.shiftKey) { ev.preventDefault(); newConnection(); } // Shift: New table
    if (k === 'o') { ev.preventDefault(); openFile(); }
    if (k === ',' && !settings.open) { ev.preventDefault(); openSettings(); }
  }

  // Most recently opened first; never-opened connections after, by name.
  const recent = $derived([...conns].sort((a, b) => (b.last_used ?? 0) - (a.last_used ?? 0) || a.name.localeCompare(b.name)));

  // One key per page: changing it remounts the page, which fades it in.
  const pageKey = $derived(
    !loaded || booting ? 'boot' // start-up loader, then the start screen fades in
      : screen === 'main' && active ? `main:${active.id}`
      : screen,
  );
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Page changes fade in quickly. The first reveal (start-up loader → start screen) is slower and waits for the loader to
  // fade out, so the two crossfade smoothly instead of cutting.
  let firstReveal = true;
  const fadeIn = () => {
    const first = firstReveal && !booting && loaded;
    if (first) firstReveal = false;
    return still ? { duration: 0 } : first ? { duration: 450, delay: 160, easing: cubicOut } : { duration: 180 };
  };

  reload();
</script>

<svelte:window {onkeydown} />

<div class="view" class:veiled>
  {#key pageKey}
    <div class="page-fade" in:fade={fadeIn()}>
      {#if !loaded || booting}
        <div class="boot" role="status" aria-label="Loading" out:fade|global={{ duration: still ? 0 : 240, easing: cubicOut }}>
          <img src="/icon.png" width="96" height="96" alt="" />
          <h1>QueryDB</h1>
          <div class="bar"></div>
        </div>
      {:else if screen === 'main' && active}
        <Workspace conn={active} all={conns} {openIds} onopen={open} onclose={closeConn} onnew={newConnection} onhome={leaveWorkspace} />
      {:else}
        <Welcome
          conns={recent}
          {openIds}
          {error}
          onnew={newConnection}
          onurl={(p) => edit(null, undefined, p)}
          onopenfile={() => openFile()}
          onopenfolder={() => openFile(true)}
          onopen={openHere}
          onedit={(c) => edit(c)}
          ondelete={remove}
        />
      {/if}
    </div>
  {/key}
  <!-- No title bar (titleBarStyle Overlay): this strip drags the window. The other pages have their own drag regions. -->
  <!-- Also shows over the workspace while switching connection; the workspace's own work uses the line under its tabs. -->
  <div class="progress" class:on={pending > 0} role="progressbar" aria-label="Loading" aria-hidden={pending === 0}></div>

  {#if settings.open}<Settings />{/if}

  {#if picking}
    <DatabasePicker onpick={(k) => { picking = false; edit(null, k); }} onclose={() => (picking = false)} />
  {/if}

  {#if dialog}
    {#key dialog}
      <ConnectionDialog
        conn={dialog.conn}
        kind={dialog.kind}
        prefill={dialog.prefill}
        folders={folders}
        onchange={() => newConnection()}
        onclose={() => (dialog = null)}
        onsaved={async (c, connect, reconnect) => {
          if (reconnect && openIds.includes(c.id)) await closeConn(c.id); // open() would only switch to the old session
          await reload();
          if (connect) await open(c.id); // throws on failure: the dialog stays open and shows why
          else go('home');
          dialog = null;
        }}
        ondeleted={() => { if (dialog?.conn) { openIds = openIds.filter((x) => x !== dialog!.conn!.id); ws.forget(dialog.conn.id); } dialog = null; reload(); }}
      />
    {/key}
  {/if}
</div>

<style>
  /* Wrapper the fade runs on; it passes the full window size through to the page. */
  .view { position: relative; transition: opacity 0.2s ease-out; } /* holds the progress line */
  .view.veiled { opacity: 0; transition: none; } /* off at once: the new page never shows at the old size */
  @media (prefers-reduced-motion: reduce) { .view { transition: none; } }
  .page-fade { position: absolute; inset: 0; display: flex; } /* stacked, so an outgoing page can fade under the incoming one */
  /* Start-up: logo, name and a progress bar centred in the whole window */
  .boot { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; background: var(--surface); color: var(--text); }
  .boot > * { animation: boot-in 0.5s cubic-bezier(0.22, 1, 0.36, 1) both; }
  .boot h1 { animation-delay: 0.08s; }
  .boot .bar { animation-delay: 0.16s; }
  @keyframes boot-in { from { opacity: 0; transform: translateY(6px) scale(0.98); } to { opacity: 1; transform: none; } }
  .boot h1 { margin: 0; font-size: 22px; font-weight: 600; letter-spacing: 0.2px; }
  .boot .bar { width: 140px; height: 3px; border-radius: 2px; background: var(--border-soft); overflow: hidden; margin-top: 6px; }
  .boot .bar::after { content: ''; display: block; width: 40%; height: 100%; border-radius: 2px; background: var(--accent); animation: boot-slide 1.1s ease-in-out infinite; }
  @keyframes boot-slide { from { transform: translateX(-100%); } to { transform: translateX(250%); } }
  @media (prefers-reduced-motion: reduce) { .boot > * { animation: none; } .boot .bar::after { animation: none; width: 100%; opacity: 0.5; } }
  /* Pages keep their controls below 38px, clear of the traffic lights; Welcome's corner toggle sits above it (z-index). */
</style>
