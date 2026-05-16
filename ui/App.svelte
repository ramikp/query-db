<script lang="ts">
  import { mod } from './lib/platform';
  import { fade } from 'svelte/transition';
  import { open as openDialog } from '@tauri-apps/plugin-dialog';
  import { getCurrentWindow, LogicalSize } from '@tauri-apps/api/window';
  import { api, errMsg, isDesktop, DESKTOP_ONLY, type Conn } from './lib/api';
  import type { Prefill } from './lib/kinds';
  import Welcome from './pages/Welcome.svelte';
  import DatabasePicker from './pages/DatabasePicker.svelte';
  import ConnectionDialog from './components/connections/ConnectionDialog.svelte';
  import Workspace from './pages/Workspace.svelte';
  import { ws } from './lib/workspace.svelte';

  // Pages: home (Welcome: every saved connection) ⇄ picker (new connection) → workspace.
  // Connection details open as a dialog over whichever page is showing.
  type Screen = 'home' | 'pick' | 'main';
  let screen = $state<Screen>('home');
  let conns = $state<Conn[]>([]);
  let loaded = $state(false);
  let error = $state('');
  let dialog = $state<{ conn: Conn | null; kind?: string; prefill?: Prefill } | null>(null);
  let pickFrom = $state<Screen>('home'); // where the picker's Back goes
  let active = $state<Conn | null>(null);
  let openIds = $state<string[]>([]); // connections lib.rs holds open, in the order they were opened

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

  async function reload() {
    try {
      conns = await track(api.listConnections());
    } catch (e) {
      error = errMsg(e);
    }
    loaded = true;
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
      const c = await track(api.openConnection(id));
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
    if (screen !== 'pick') pickFrom = screen; // back returns there, the workspace included
    screen = 'pick';
  }

  function go(to: Screen) {
    error = '';
    screen = to;
    reload();
  }

  /** ⌘O / "Open file": pick a SQLite file, reuse its saved connection or create one, and open it. */
  async function openFile() {
    if (!isDesktop) return void (error = DESKTOP_ONLY);
    let path: string | null;
    try {
      path = (await openDialog({
        multiple: false,
        directory: false,
        title: 'Open a SQLite database',
        filters: [{ name: 'SQLite database', extensions: ['sqlite', 'sqlite3', 'db', 'db3', 's3db'] }],
      })) as string | null;
    } catch (e) {
      error = `Could not open the file picker: ${errMsg(e)}`;
      return;
    }
    if (!path) return; // cancelled
    try {
      let c = conns.find((x) => x.driver === 'sqlite' && x.database === path);
      c ??= await track(api.saveConnection(
        { id: '', name: path.split('/').pop()!.replace(/\.[^.]+$/, ''), driver: 'sqlite', kind: 'SQLite', tags: ['LOCAL'], host: '', port: '', user: '', database: path },
        null,
      ));
      await reload();
      await open(c.id);
    } catch (e) {
      error = `Could not open ${path}: ${errMsg(e)}`;
    }
  }

  // Window size: home is small and remembers the size you leave it at (localStorage); every other page
  // (connections, new connection, workspace) fills the screen (maximized, not macOS full screen).
  type Shape = 'small' | 'max';
  type Saved = { w: number; h: number; max: boolean };
  const SHAPES: Record<Shape, { min: [number, number]; size: Saved }> = {
    small: { min: [760, 500], size: { w: 900, h: 580, max: false } },
    max: { min: [900, 600], size: { w: 1440, h: 860, max: true } },
  };
  const winKey = (s: Shape) => `querydb.win3.${s}`; // renamed when the home layout changed size
  const want = $derived<Shape>(screen === 'home' ? 'small' : 'max'); // every page but home fills the screen, like the workspace
  let shape: Shape | null = null; // last size asked for; null: apply the saved home size at launch too
  let settled = $state<Shape | null>(null); // last size the window finished animating to
  // While the window animates, the page is hidden (same render as the page switch, so it never shows at the old
  // size), then fades in at the new size once fit_window returns, which is when macOS's animation has finished.
  const veiled = $derived(isDesktop && settled !== null && want !== settled);
  let resizing = Promise.resolve();
  $effect(() => {
    const to = want;
    if (!isDesktop || to === shape) return;
    const left = shape;
    shape = to;
    const w = getCurrentWindow();
    resizing = resizing.then(async () => {
      if (left && left !== 'max') {
        const [max, size, scale] = await Promise.all([w.isMaximized(), w.innerSize(), w.scaleFactor()]);
        const l = size.toLogical(scale);
        localStorage.setItem(winKey(left), JSON.stringify({ w: Math.round(l.width), h: Math.round(l.height), max }));
      }
      const { min, size: dflt } = SHAPES[to];
      let s = dflt;
      if (to !== 'max') try { s = { ...dflt, ...JSON.parse(localStorage.getItem(winKey(to)) ?? '{}') }; } catch {}
      const floor = () => w.setMinSize(new LogicalSize(...min));
      const fit = () => api.fitWindow(Math.max(s.w, min[0]), Math.max(s.h, min[1]), s.max); // animated on macOS (lib.rs)
      // shrinking: lower the floor first (or the size is clamped to it); growing: raise it after (or the window jumps)
      if (to === 'small') { await floor(); await fit(); } else { await fit(); await floor(); }
    }).catch(() => {}).finally(() => (settled = to));
  });

  // ⌘N new connection, ⌘O open a file — from anywhere
  function onkeydown(ev: KeyboardEvent) {
    if (!mod(ev)) return;
    const k = ev.key.toLowerCase();
    if (k === 'n' && !ev.shiftKey) { ev.preventDefault(); newConnection(); } // Shift: New table
    if (k === 'o') { ev.preventDefault(); openFile(); }
  }

  // Most recently opened first; never-opened connections after, by name.
  const recent = $derived([...conns].sort((a, b) => (b.last_used ?? 0) - (a.last_used ?? 0) || a.name.localeCompare(b.name)));

  // One key per page: changing it remounts the page, which fades it in.
  const pageKey = $derived(
    !loaded ? 'loading'
      : screen === 'main' && active ? `main:${active.id}`
      : screen,
  );
  const fadeIn = { duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 180 };

  reload();
</script>

<svelte:window {onkeydown} />

<div class="view" class:veiled>
  {#key pageKey}
    <div class="page-fade" in:fade={fadeIn}>
      {#if !loaded}
        <!-- first load: nothing yet -->
      {:else if screen === 'main' && active}
        <Workspace conn={active} all={conns} {openIds} onopen={open} onclose={closeConn} onnew={newConnection} onhome={leaveWorkspace} />
      {:else if screen === 'pick'}
        <DatabasePicker onpick={(k) => edit(null, k)} onclose={() => go(pickFrom)} />
      {:else}
        <Welcome
          conns={recent}
          {openIds}
          {error}
          onnew={newConnection}
          onurl={(p) => edit(null, undefined, p)}
          onopenfile={openFile}
          onopen={openHere}
          onedit={(c) => edit(c)}
        />
      {/if}
    </div>
  {/key}
  <!-- No title bar (titleBarStyle Overlay): this strip drags the window. The other pages have their own drag regions. -->
  {#if screen === 'pick'}<div class="drag" data-tauri-drag-region></div>{/if}
  <!-- Also shows over the workspace while switching connection; the workspace's own work uses the line under its tabs. -->
  <div class="progress" class:on={pending > 0} role="progressbar" aria-label="Loading" aria-hidden={pending === 0}></div>

  {#if dialog}
    {#key dialog}
      <ConnectionDialog
        conn={dialog.conn}
        kind={dialog.kind}
        prefill={dialog.prefill}
        onclose={() => (dialog = null)}
        onsaved={async (c, connect) => {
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
  .page-fade { flex: 1; min-width: 0; display: flex; }
  /* Pages keep their controls below 38px, clear of the traffic lights; Welcome's corner toggle sits above it (z-index). */
  .drag { position: fixed; top: 0; left: 0; right: 0; height: 38px; }
</style>
