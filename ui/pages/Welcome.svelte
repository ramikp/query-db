<script lang="ts">
  // Start screen: brand panel on the left; on the right a search over saved connections.
  // Recent connections by default; All connections (footer) swaps in every saved one, with tag chips to filter.
  // Search always looks through all of them. ↑/↓ move, Enter opens (⌘1–⌘9 too, unlabelled), the pencil (hover) edits.
  // Pasting a connection URL here skips the search and opens New connection filled in from it.
  import { keys, mod, vault } from '../lib/platform';
  import Icon from '../components/icons/Icon.svelte';
  import type { Conn } from '../lib/api';
  import { ago, hostOf, isFile, kindColor, kindOf, parseUrl, tagColor, type Prefill } from '../lib/kinds';
  import Badge from '../components/shared/Badge.svelte';
  import ThemeToggle from '../components/shared/ThemeToggle.svelte';
  import { getVersion } from '@tauri-apps/api/app';
  import { errMsg, isDesktop } from '../lib/api';
  import { allTags } from '../lib/tags.svelte';
  import { check, type Update } from '@tauri-apps/plugin-updater';
  import { relaunch } from '@tauri-apps/plugin-process';

  let { conns, openIds, error, onnew, onurl, onopenfile, onopenfolder, onopen, onedit }: {
    conns: Conn[]; // every saved connection, most recently used first
    openIds: string[]; // still connected in the background
    error: string;
    onnew: () => void; // the database picker
    onurl: (p: Prefill) => void; // the connection form, filled from a URL
    onopenfile: () => void;
    onopenfolder: () => void;
    onopen: (id: string) => Promise<void>;
    onedit: (c: Conn) => void;
  } = $props();

  let q = $state('');
  let picked = $state<string | null>(null);
  let connecting = $state<string | null>(null);
  let listEl = $state<HTMLDivElement>();
  let version = $state('');
  let opening = $state(false); // the Open menu
  const SUPPORTED = ['PostgreSQL', 'MySQL', 'MariaDB', 'SQLite', 'MongoDB', 'Neo4j', 'OpenSearch', 'Apache Druid', 'Elasticsearch', 'ClickHouse', 'Trino', 'Turso (libSQL)', 'Amazon Redshift', 'Supabase'];
  if (isDesktop) getVersion().then((v) => (version = v), () => {});

  // A newer signed release, looked for at start-up: download, install and restart from here.
  let update = $state.raw<Update | null>(null); // raw: a proxy would break the plugin object's private fields
  let updating = $state(false);
  let status = $state(''); // why an install failed
  if (isDesktop) check().then((u) => (update = u), () => {}); // quiet when it fails: being offline is normal

  async function install() {
    if (!update || updating) return;
    updating = true;
    status = '';
    try {
      await update.downloadAndInstall();
      await relaunch(); // Windows has already quit for its installer by now
    } catch (e) {
      status = `Update failed: ${errMsg(e)}`;
      updating = false;
    }
  }

  let tree = $state(localStorage.getItem('querydb.welcomeTree') === '1'); // flat list, or folders you can collapse
  const setTree = (v: boolean) => { tree = v; localStorage.setItem('querydb.welcomeTree', v ? '1' : '0'); };
  let shut = $state<string[]>([]); // collapsed folders
  let tag = $state('All');
  let recentOnly = $state(true);
  const showAll = $derived(!recentOnly || tree); // Tree always lists every connection
  const RECENT = 6;
  const tags = $derived(allTags(conns.flatMap((c) => c.tags)).filter((t) => conns.some((c) => c.tags.includes(t))));
  const found = $derived(
    q.trim() || showAll
      ? conns.filter(
          (c) => (!showAll || tag === 'All' || c.tags.includes(tag))
            && (!q.trim() || `${c.name} ${c.kind} ${c.host} ${c.database} ${c.tags.join(' ')}`.toLowerCase().includes(q.trim().toLowerCase())),
        )
      : conns.slice(0, RECENT),
  );
  // All view, no search: grouped by folder (unfiled first), with a header above each folder's first row.
  const grouped = $derived(tree && !q.trim());
  // A folder is a path: "Client A/Prod" sits inside "Client A".
  const segs = (c?: Conn) => (c?.folder ?? '').split('/').map((s) => s.trim()).filter(Boolean);
  const paths = (c?: Conn) => segs(c).map((_, d, a) => a.slice(0, d + 1).join('/'));
  const byPath = (a: Conn, b: Conn) => {
    const [x, y] = [segs(a), segs(b)];
    for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i].localeCompare(y[i]);
    return x.length - y.length;
  };
  const shown = $derived(grouped ? [...found].sort(byPath) : found);
  const list = $derived(grouped ? shown.filter((c) => !paths(c).some((p) => shut.includes(p))) : shown); // what ↑/↓ and ⌘1–9 walk
  /** Folder headers that start above row i, unless an enclosing folder is collapsed. */
  const heads = (i: number) => {
    if (!grouped) return [];
    const [now, was] = [paths(shown[i]), paths(shown[i - 1])];
    return now.flatMap((p, d) => (p !== was[d] && !now.slice(0, d).some((a) => shut.includes(a)) ? [{ p, d, name: segs(shown[i])[d] }] : []));
  };
  const fold = (f: string) => (shut = shut.includes(f) ? shut.filter((x) => x !== f) : [...shut, f]);

  $effect(() => {
    if (!list.some((c) => c.id === picked)) picked = list[0]?.id ?? null;
  });

  async function open(id: string) {
    if (connecting) return;
    picked = id;
    connecting = id;
    try {
      await onopen(id); // on success App switches to the workspace
    } finally {
      connecting = null;
    }
  }

  function onpaste(ev: ClipboardEvent) {
    const p = parseUrl(ev.clipboardData?.getData('text') ?? '');
    if (p) { ev.preventDefault(); onurl(p); }
  }

  function onkeydown(ev: KeyboardEvent) {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      const p = parseUrl(q); // typed rather than pasted
      if (p && !list.length) onurl(p);
      else if (picked) open(picked);
      return;
    }
    if (mod(ev) && /^[1-9]$/.test(ev.key) && list[+ev.key - 1]) return void (ev.preventDefault(), open(list[+ev.key - 1].id));
    const d = ev.key === 'ArrowDown' ? 1 : ev.key === 'ArrowUp' ? -1 : 0;
    if (!d || !list.length) return;
    ev.preventDefault();
    const i = list.findIndex((c) => c.id === picked);
    picked = list[Math.max(0, Math.min(list.length - 1, i + d))].id;
    queueMicrotask(() => listEl?.querySelector('.on')?.scrollIntoView({ block: 'nearest' }));
  }
</script>

<!-- Split: a centred brand panel on the left (who we are, what we connect to), the launcher on the right. -->
<!-- With nothing saved there is no search box, so a pasted connection URL is caught here instead. -->
<main class="welcome" {onpaste}>
  <aside class="hero brand-panel" data-tauri-drag-region>
    <div class="hero-in">
      <img src="/icon.png" width="104" height="104" alt="" />
      <h1>QueryDB</h1>
      {#if version}<span class="ver">Version {version}</span>{/if}
      <p class="about">Browse, query and edit your data<br />across all your databases.</p>
      <ul class="dbs" aria-label="Works with">
        {#each SUPPORTED as k (k)}<li title={k}><Badge kind={k} /></li>{/each}
      </ul>
      <!-- Keeps its height while empty, so the panel doesn't shift when the check answers. -->
      <div class="upgrade" role="status">
        {#if update}
          <p class="new">Update available: version {update.version}</p>
          <div class="actions">
            <button type="button" disabled={updating} onclick={install}>{updating ? 'Updating…' : 'Update now'}</button>
            <a href="https://github.com/ramikp/query-db/releases/tag/v{update.version}" target="_blank">What's new</a>
          </div>
        {/if}
        {#if status}<p class="status-line sel-text">{status}</p>{/if}
      </div>
    </div>
    <p class="safe"><Icon name="lock" size={11} />Passwords stay in your {vault}.</p>
  </aside>

  <section class="side">
    <!-- With nothing saved there is no footer (the empty state has the buttons; ⌘N and ⌘O still work), so the theme switch sits in the corner. -->
    {#if !conns.length}<span class="corner"><ThemeToggle compact /></span>{/if}
    <div class="launcher" role="presentation" onmouseleave={() => (picked = list[0]?.id ?? null)}>
      <!-- Search (a filled field); below, a Recent | All segmented control and tag filters. -->
      <!-- Search bar edge to edge, with the Recent | All switch inside it on the right. Tag filters below, on All only. -->
      {#if conns.length}
      <div class="head">
        <div class="top">
          <label class="search">
            <Icon name="search" size={15} />
            <!-- svelte-ignore a11y_autofocus -->
            <input
              bind:value={q}
              {onkeydown}
              {onpaste}
              placeholder="Search connections"
              aria-label="Search connections"
              aria-controls="start-list"
              spellcheck="false"
              autocomplete="off"
              autofocus
            />
            {#if q}<button type="button" class="clear" aria-label="Clear search" onclick={() => (q = '')}><Icon name="close" size={10} stroke={2.6} /></button>{/if}
            {#if conns.length && !tree}
              <span class="seg" role="tablist" aria-label="Show">
                <button type="button" role="tab" aria-selected={!showAll} class:on={!showAll} onclick={() => { recentOnly = true; tag = 'All'; }}>Recent</button>
                <button type="button" role="tab" aria-selected={showAll} class:on={showAll} onclick={() => { recentOnly = false; tag = 'All'; }}>All <small>{conns.length}</small></button>
              </span>
            {/if}
            <span class="seg views" role="group" aria-label="Layout">
              <button type="button" class:on={!tree} aria-pressed={!tree} aria-label="List" data-tip="List" onclick={() => setTree(false)}><Icon name="rows" size={14} /></button>
              <button type="button" class:on={tree} aria-pressed={tree} aria-label="Tree" data-tip="Tree (All view)" onclick={() => setTree(true)}><Icon name="tree" size={14} /></button>
            </span>
          </label>
        </div>
        {#if showAll && tags.length}
          <div class="chips" role="group" aria-label="Filter by tag">
            {#each tags as t (t)}
              <button class="tag" class:on={tag === t} aria-pressed={tag === t} style:--t={tagColor(t)} onclick={() => (tag = tag === t ? 'All' : t)}>
                {t}
              </button>
            {/each}
          </div>
        {/if}
      </div>
      {/if}

      <div class="body" class:tree={grouped} id="start-list" bind:this={listEl} role="listbox" aria-label="Connections" aria-live="polite">
          {#each shown as c, i (c.id)}
            {@const live = openIds.includes(c.id)}
            {#each heads(i) as h (h.p)}
              <button type="button" class="folder" style:--d={h.d} aria-expanded={!shut.includes(h.p)} onclick={() => fold(h.p)}><Icon name="tri" size={11} class={shut.includes(h.p) ? 'shut' : ''} /><Icon name="folder" size={12} />{h.name}</button>
            {/each}
            {#if list.includes(c)}
            <div class="row" style:--d={grouped ? segs(c).length : 0} class:on={c.id === picked} style:--k={kindColor(kindOf(c.kind))}>
              <button type="button" role="option" class="conn" aria-selected={c.id === picked}
                disabled={!!connecting && connecting !== c.id} aria-busy={connecting === c.id}
                onmousemove={() => (picked = c.id)} onclick={() => open(c.id)}>
                <span class="logo"><Badge kind={c.kind} />{#if live}<i class="live" title="Connected"></i>{/if}</span>
                <span class="txt">
                  <span class="line1">
                    <b class="ellipsis">{c.name}</b>
                    {#each c.tags as t (t)}<span class="tag" style:--t={tagColor(t)}>{t}</span>{/each}
                  </span>
                  <span class="line2">
                    <span class="where ellipsis" title={c.kind || c.driver}>{isFile(c.driver) ? c.database : `${hostOf(c)}${c.database ? ` / ${c.database}` : ''}`}</span>
                  </span>
                </span>
                <span class="end">
                  {#if connecting === c.id}
                    <span class="status" role="status"><Icon name="loader" size={13} class="spin" />Connecting…</span>
                  {:else}
                    <time class:connected={live}>{live ? 'Connected' : c.last_used ? ago(c.last_used) : 'Never opened'}</time>
                  {/if}
                </span>
              </button>
              <button type="button" class="edit" aria-label="Edit {c.name}" data-tip="Edit" data-tip-pos="end" onclick={() => onedit(c)}><Icon name="edit" size={14} /></button>
            </div>
            {/if}
          {:else}
            <div class="none">
              {#if conns.length}
                <p>No connection matches{q.trim() ? ` “${q.trim()}”` : ''}{tag !== 'All' ? ` in ${tag}` : ''}.</p>
                <p class="sub"><button class="link" onclick={() => { q = ''; tag = 'All'; }}>Clear filters</button> or <button class="link" onclick={onnew}>add a new connection</button></p>
              {:else}
                <span class="empty-icon"><Icon name="database" size={34} stroke={1.6} /><i><Icon name="plus" size={14} stroke={2.6} /></i></span>
                <h2>No connections yet</h2>
                <p class="sub">Create your first connection to get started.</p>
                <div class="empty-actions">
                  <button class="primary" onclick={onnew}><Icon name="plus" size={15} stroke={2.4} />Create your first connection</button>
                  <button onclick={onopenfile}><Icon name="table" size={15} />Open data file…</button>
                  <button onclick={onopenfolder}><Icon name="folder" size={15} />Open data folder…</button>
                </div>
              {/if}
            </div>
          {/each}
      </div>

      {#if error}<p class="error sel-text" role="alert">{error}</p>{/if}
      {#if conns.length}
      <footer>
        <button onclick={onnew}><Icon name="plus" size={14} stroke={2.2} />New connection<kbd>{keys('⌘N')}</kbd></button>
        <!-- The system picker takes files or folders, not both, so Open asks which. ⌘O goes straight to a file. -->
        <div class="menu-wrap" onfocusout={(ev) => { if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) opening = false; }}
          onkeydown={(ev) => { if (ev.key === 'Escape') opening = false; }} role="presentation">
          <!-- WebKit doesn't focus a clicked button, so focus it here: leaving it is what closes the menu. -->
          <button aria-haspopup="true" aria-expanded={opening} onclick={(ev) => { ev.currentTarget.focus(); opening = !opening; }}><Icon name="folder" size={14} />Open<kbd>{keys('⌘O')}</kbd></button>
          {#if opening}
            <div class="menu">
              <button onmousedown={(ev) => ev.preventDefault()} onclick={() => { opening = false; onopenfile(); }}>File…<small>SQLite, CSV, Parquet</small></button>
              <button onmousedown={(ev) => ev.preventDefault()} onclick={() => { opening = false; onopenfolder(); }}>Folder…<small>CSV, Parquet</small></button>
            </div>
          {/if}
        </div>
        <span class="theme" data-tips-up><ThemeToggle compact /></span>
      </footer>
      {/if}
    </div>
  </section>
</main>

<style>
  .welcome {
    --bolt: #f5a524; /* the lightning bolt from the app icon */
    flex: 1; min-width: 0; display: grid; grid-template-columns: clamp(340px, 34%, 460px) minmax(0, 1fr); background: var(--surface);
  }

  /* Colours come from .brand-panel (app.css), shared with the Connections page. */
  /* Centred, sitting a little above the middle: a Mac about-box, not a landing page. */
  .hero { position: relative; display: flex; flex-direction: column; min-width: 0; padding: 32px 32px 18px; text-align: center; }
  .hero-in { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; }
  .hero img { display: block; filter: drop-shadow(0 10px 22px rgba(0, 0, 0, 0.22)); }
  h1 { margin: 16px 0 0; font-size: 34px; font-weight: 700; letter-spacing: -0.035em; color: var(--h-text); }
  .ver { margin-top: 6px; font-size: 14px; font-weight: 600; color: var(--h-faint); font-variant-numeric: tabular-nums; }
  .about { white-space: pre-line; margin: 18px 0 0; line-height: 1.6; font-size: 14px; color: var(--h-soft); }
  .dbs { display: flex; flex-wrap: wrap; justify-content: center; gap: 10px 8px; margin: 72px 0 0; padding: 0; list-style: none; }
  .dbs :global(.badge) { width: 34px; height: 34px; border-radius: 10px; font-size: 11px;  flex: none; }
  .upgrade { min-height: 96px; display: flex; flex-direction: column; align-items: center; }
  .new { margin: 18px 0 0; font-size: 14px; font-weight: 500; color: color-mix(in srgb, var(--bolt) 65%, var(--h-text)); }
  .actions { display: flex; gap: 10px; margin-top: 14px; }
  .actions button, .actions a {
    display: inline-flex; align-items: center; justify-content: center; min-width: 100px; height: 30px; padding: 0 14px;
    border: 1px solid var(--border); border-radius: 6px; background: var(--h-chip); color: var(--h-text);
    font: inherit; font-size: 13px; text-decoration: none; cursor: pointer;
  }
  .actions button:hover, .actions a:hover { background: var(--hover); }
  .actions button:disabled { opacity: 0.6; cursor: progress; }
  .actions button:focus-visible, .actions a:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .status-line { margin: 10px 0 0; font-size: 12px; line-height: 18px; color: var(--h-faint); }
  .safe { display: flex; align-items: center; justify-content: center; gap: 6px; margin: 0; font-size: 10.5px; color: var(--h-faint); }
  .corner { position: absolute; top: 14px; right: 16px; z-index: 1; display: flex; }
  footer .theme { margin-left: auto; display: flex; }

  .side { position: relative; display: flex; flex-direction: column; min-width: 0; min-height: 0; }

  /* The launcher fills the right side: field, results, actions. */
  .launcher { flex: 1; min-height: 0; display: flex; flex-direction: column; }


  .body { flex: 1; min-height: 0; overflow-y: auto; padding: 8px 8px 8px 12px; }
  .head { flex: none; display: flex; flex-direction: column; }
  .top { display: flex; align-items: center; gap: 8px; }
  .search {
    flex: 1; min-width: 0; display: flex; align-items: center; gap: 10px; height: 54px; padding: 0 12px 0 20px;
    border-bottom: 1px solid var(--border-soft); background: var(--sunken); color: var(--text-3);
  }
  .search input { flex: 1; min-width: 0; height: 100%; border: 0; outline: none; background: none; color: var(--text); font: inherit; font-size: 15px; }
  .search input::placeholder { color: var(--text-3); }
  .clear { flex: none; display: grid; place-items: center; width: 18px; height: 18px; border: 0; border-radius: 50%; background: var(--text-3); color: var(--surface); cursor: pointer; }
  .clear:hover { background: var(--text-2); }

  /* Recent | All: a macOS-style segmented control */
  .seg { flex: none; display: flex; padding: 3px; border-radius: 999px; background: var(--hover); }
  .seg button {
    display: flex; align-items: center; gap: 6px; height: 28px; padding: 0 13px; border: 0; border-radius: 999px;
    background: none; color: var(--text-2); font: inherit; font-size: 12.5px; font-weight: 500; cursor: pointer;
  }
  .seg button:hover { color: var(--text); }
  .seg button.on { background: var(--surface); color: var(--text); font-weight: 600; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12), 0 0 0 0.5px rgba(0, 0, 0, 0.06); }
  :global([data-theme='dark']) .seg button.on { background: color-mix(in srgb, var(--text) 16%, var(--surface)); box-shadow: none; }
  .seg button:focus-visible { outline: 2px solid var(--accent); }
  .search .seg { margin-left: 2px; }
  .seg small { font-size: 11px; font-weight: 500; color: var(--text-3); font-variant-numeric: tabular-nums; }
  .seg button:focus-visible, .chips button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

  .chips { display: flex; align-items: center; gap: 6px; padding: 10px 20px 2px; overflow-x: auto; scrollbar-width: none; }
  /* Tag filters: the same small pills as on the rows, in each tag's own colour; the chosen one is outlined. */
  .chips button { flex: none; border: 0; font-family: inherit; cursor: pointer; }
  .chips button:hover { filter: brightness(0.96); }
  :global([data-theme='dark']) .chips button:hover { filter: brightness(1.2); }
  .chips button.on { box-shadow: 0 0 0 1.5px color-mix(in srgb, var(--t) 70%, transparent); }

  /* Rows: logo (green dot when still connected), name + tags, type + where; time on the right,
     swapped for an Open hint on the selected row. Selected takes the database's brand colour. */
  .row { position: relative; }
  .views button { padding: 0; width: 30px; justify-content: center; }
  .search .views { margin-left: 0; }
  .row { margin-left: calc(var(--d, 0) * 16px); }
  .folder :global(.shut) { transform: rotate(-90deg); }
  .folder { width: 100%; border: 0; background: none; font-family: inherit; cursor: pointer; display: flex; align-items: center; gap: 6px; padding: 12px 8px 4px calc(8px + var(--d, 0) * 16px); font-size: 11px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--text-3); }
  .conn {
    position: relative; display: flex; align-items: center; gap: 13px; width: 100%; height: 58px; padding: 0 14px 0 8px;
    border: 0; border-radius: 10px; background: none; color: var(--text); font: inherit; text-align: left; cursor: default;
  }
  .row.on .conn { background: var(--hover); }
  .row.on .conn::before { content: ''; position: absolute; left: 0; top: 14px; bottom: 14px; width: 3px; border-radius: 0 3px 3px 0; background: var(--k); }
  .conn:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  :global([data-theme='dark']) .row.on .conn::before { background: color-mix(in srgb, var(--k) 60%, white); } /* dark brand colours (SQLite) stay visible */
  .conn:disabled { opacity: 0.45; }
  .logo { position: relative; flex: none; display: flex; }
  .logo :global(.badge) { width: 36px; height: 36px; border-radius: 10px; font-size: 11px; }
  .live { position: absolute; right: -2px; bottom: -2px; width: 11px; height: 11px; border-radius: 50%; background: var(--ok); box-shadow: 0 0 0 2.5px var(--surface); }
  .row.on .live { box-shadow: 0 0 0 2.5px var(--hover); }
  .txt { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
  .line1 { display: flex; align-items: center; gap: 7px; min-width: 0; }
  .line1 b { min-width: 0; font-size: 14px; font-weight: 600; letter-spacing: -0.01em; }
  .line1 .tag { flex: none; }
  .line1 .tag, .chips .tag { font-size: 9px; padding: 1px 6px; letter-spacing: 0.05em; } /* rows and filters: one small size */
  .line2 { display: flex; align-items: baseline; gap: 8px; min-width: 0; font-size: 12px; color: var(--text-3); }
  .where { min-width: 0; }
  .end { flex: none; display: flex; align-items: center; justify-content: flex-end; min-width: 84px; }
  time { font-size: 12px; color: var(--text-3); }
  time.connected { color: var(--ok); font-weight: 500; }
  .status { display: flex; align-items: center; gap: 5px; font-size: 12px; font-weight: 500; color: var(--k); }
  .edit {
    position: absolute; top: 15px; right: 10px; display: grid; place-items: center; width: 28px; height: 28px;
    border: 0; border-radius: 8px; background: none; color: var(--text-3); cursor: pointer; opacity: 0;
  }
  .row:hover .edit, .edit:focus-visible { opacity: 1; }
  .row:hover .end, .row:has(.edit:focus-visible) .end { visibility: hidden; } /* the pencil takes the time's place */
  .edit:hover { background: var(--surface); color: var(--accent); }
  .edit:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }

  .none { display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100%; padding: 0 32px; text-align: center; }
  .none p { margin: 0; font-size: 14px; color: var(--text-2); }
  .none .sub { margin-top: 8px; font-size: 13px; }
  .empty-icon { position: relative; display: grid; place-items: center; width: 70px; height: 70px; margin-bottom: 22px; border: 1px solid var(--border); border-radius: 20px; background: var(--sunken, var(--surface)); color: var(--text-2); }
  .empty-icon i { position: absolute; right: -10px; bottom: -10px; display: grid; place-items: center; width: 26px; height: 26px; border-radius: 9px; background: var(--accent); color: var(--on-accent); box-shadow: 0 4px 12px var(--glow); }
  .none h2 { margin: 0; font-size: 17px; font-weight: 700; letter-spacing: -0.02em; }
  .none h2 + .sub { margin-top: 6px; font-size: 14px; }
  .empty-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 10px; margin-top: 26px; }
  .empty-actions button { display: inline-flex; align-items: center; gap: 8px; height: 40px; padding: 0 18px; border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--text-2); font: inherit; font-size: 13.5px; font-weight: 600; cursor: pointer; }
  .empty-actions button:hover { border-color: var(--text-3); color: var(--text); }
  .empty-actions .primary { border-color: var(--accent); background: var(--accent); color: var(--on-accent); box-shadow: 0 6px 18px var(--glow); }
  .empty-actions .primary:hover { color: var(--on-accent); filter: brightness(1.08); }
  .link { border: 0; background: none; padding: 0; color: var(--accent); font: inherit; cursor: pointer; }
  .link:hover { text-decoration: underline; }

  footer { flex: none; display: flex; align-items: center; gap: 6px; min-height: 52px; padding: 0 14px; border-top: 1px solid var(--border-soft); background: var(--sunken); }
  footer button { display: flex; align-items: center; gap: 7px; height: 30px; padding: 0 9px; border: 0; border-radius: 8px; background: none; color: var(--text-2); font: inherit; font-size: 12.5px; cursor: pointer; }
  footer button:hover { background: var(--hover); color: var(--text); }
  footer button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  footer :global(svg) { color: var(--text-3); }

  /* .menu (app.css) drops downwards; the footer's has to open upwards. */
  footer .menu { top: auto; right: auto; bottom: calc(100% + 6px); left: 0; min-width: 230px; }
  .menu small { font-size: 11px; color: var(--text-3); }

  kbd { display: inline-grid; place-items: center; min-width: 20px; height: 20px; padding: 0 5px; border-radius: 5px; background: var(--hover); color: var(--text-3); font: 500 11px -apple-system, system-ui, sans-serif; }

  .error { flex: none; margin: 0; padding: 10px 22px; font-size: 12.5px; color: var(--danger); border-top: 1px solid var(--border-soft); }

</style>
