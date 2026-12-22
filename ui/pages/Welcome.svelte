<script lang="ts">
  // Start screen: brand panel on the left; on the right a search over saved connections.
  // Recent connections by default; All or Folders swap in every saved one, with tag chips to filter.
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

  let { conns, openIds, error, onnew, onurl, onopenfile, onopenfolder, onopen, onedit, ondelete }: {
    conns: Conn[]; // every saved connection, most recently used first
    openIds: string[]; // still connected in the background
    error: string;
    onnew: () => void; // the database picker
    onurl: (p: Prefill) => void; // the connection form, filled from a URL
    onopenfile: () => void;
    onopenfolder: () => void;
    onopen: (id: string) => Promise<void>;
    onedit: (c: Conn) => void;
    ondelete: (c: Conn) => void; // asked twice here: the trash turns into “Delete?” first
  } = $props();

  let q = $state('');
  let picked = $state<string | null>(null);
  let connecting = $state<string | null>(null);
  let listEl = $state<HTMLDivElement>();
  let version = $state('');
  let opening = $state(false); // the Open menu
  let tagMenu = $state(false); // the tag filter menu
  let armed = $state<string | null>(null); // the card whose trash is waiting for a second click
  let nav = $state(false); // the keyboard is driving: show the picked card even when the pointer is elsewhere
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

  let opened = $state<string[]>([]); // expanded folders: every folder starts collapsed
  let picks = $state<string[]>([]); // tags chosen in the filter: a connection with any of them is shown
  let recentOnly = $state(true);
  const showAll = $derived(!recentOnly); // All is the folder view; Recent is a flat list
  const RECENT = 6;
  const tags = $derived(allTags(conns.flatMap((c) => c.tags)).filter((t) => conns.some((c) => c.tags.includes(t))));
  const found = $derived(
    q.trim() || showAll
      ? conns.filter(
          (c) => (!showAll || !picks.length || c.tags.some((t) => picks.includes(t)))
            && (!q.trim() || `${c.name} ${c.kind} ${c.host} ${c.database} ${c.tags.join(' ')}`.toLowerCase().includes(q.trim().toLowerCase())),
        )
      : conns.slice(0, RECENT),
  );
  // All view, no search: every connection on one page as a folder tree (folders first, unfiled last).
  const grouped = $derived(showAll && !q.trim());
  // A folder is a path: "Client A/Prod" sits inside "Client A".
  const segs = (c?: Conn) => (c?.folder ?? '').split('/').map((s) => s.trim()).filter(Boolean);
  const paths = (c?: Conn) => segs(c).map((_, d, a) => a.slice(0, d + 1).join('/')); // every folder a connection sits in, outermost first
  const byPath = (a: Conn, b: Conn) => {
    const [x, y] = [segs(a), segs(b)];
    if (!x.length || !y.length) return +!x.length - +!y.length; // unfiled connections go last
    for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i].localeCompare(y[i]);
    return y.length - x.length; // inside a folder: sub-folders first, then its own connections
  };
  const shown = $derived(grouped ? [...found].sort(byPath) : found);
  /** In the tree each top-level folder (and the unfiled rest) is one card; otherwise everything is a single plain group. */
  const groups = $derived.by(() => {
    const out: { key: string; items: { c: Conn; i: number }[] }[] = [];
    shown.forEach((c, i) => {
      const key = grouped ? (segs(c)[0] ?? '') : '';
      if (out.at(-1)?.key === key) out.at(-1)!.items.push({ c, i });
      else out.push({ key, items: [{ c, i }] });
    });
    return out;
  });
  const list = $derived(grouped ? shown.filter((c) => !paths(c).some((p) => !opened.includes(p))) : shown); // what ↑/↓ and ⌘1–9 walk
  /** The folder rows that start above row i (outer to inner), unless an outer folder is collapsed. */
  const heads = (i: number) => {
    if (!grouped) return [];
    const [now, was] = [paths(shown[i]), paths(shown[i - 1])];
    return now.flatMap((p, d) => (p !== was[d] && !now.slice(0, d).some((a) => !opened.includes(a)) ? [{ p, d, name: segs(shown[i])[d] }] : []));
  };
  const inside = (p: string) => shown.filter((x) => paths(x).includes(p)).length; // connections in a folder, sub-folders included
  const subs = (p: string) => new Set(shown.flatMap(paths).filter((x) => x.startsWith(p + '/'))).size; // folders inside it, at any depth
  const fold = (f: string) => (opened = opened.includes(f) ? opened.filter((x) => x !== f) : [...opened, f]);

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
    nav = true;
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
    <!-- With nothing saved there is no header (the empty state has the buttons; ⌘N and ⌘O still work), so the theme switch sits in the corner. -->
    {#if !conns.length}<span class="corner"><ThemeToggle compact /></span>{/if}
    <div class="launcher" class:nav role="presentation" onmouseleave={() => { nav = false; picked = list[0]?.id ?? null; }}>
      {#if conns.length}
        <header class="top">
          <div>
            <h2>Connections</h2>
            <p>Open a saved database, or add a new one from the bar below.</p>
          </div>
          <p class="stats">{conns.length} {conns.length === 1 ? 'connection' : 'connections'}{#if openIds.length}<span class="pill"><i></i>{openIds.length} connected</span>{/if}</p>
        </header>

        <div class="filters">
          <label class="search">
            <Icon name="search" size={15} />
            <!-- svelte-ignore a11y_autofocus -->
            <input
              bind:value={q}
              {onkeydown}
              {onpaste}
              placeholder="Search by name, host, database or tag"
              aria-label="Search connections"
              aria-controls="start-list"
              spellcheck="false"
              autocomplete="off"
              autofocus
            />
            {#if q}<button type="button" class="clear" aria-label="Clear search" onclick={() => (q = '')}><Icon name="close" size={10} stroke={2.6} /></button>{/if}
          {#if showAll && tags.length}
            <!-- Tag filter: a button in the bar; the chosen tag shows as a chip with a ✕. -->
            <div class="menu-wrap" onfocusout={(ev) => { if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) tagMenu = false; }}
              onkeydown={(ev) => { if (ev.key === 'Escape') tagMenu = false; }} role="presentation">
              <!-- Each chosen tag is a chip with its own ✕. The trigger stays the same button (+ once something is picked), so it keeps focus and the menu stays open while ticking. -->
              <span class="tagbtn" class:on={picks.length}>
                {#each picks as t (t)}
                  <span class="tag chip" style:--t={tagColor(t)}>{t}<button type="button" class="cx" aria-label="Remove {t}" onclick={() => (picks = picks.filter((x) => x !== t))}><Icon name="close" size={8} stroke={3} /></button></span>
                {/each}
                <button type="button" class="trig" aria-label={picks.length ? 'Add a tag filter' : 'Tags'} aria-haspopup="true" aria-expanded={tagMenu} onclick={(ev) => { ev.currentTarget.focus(); tagMenu = !tagMenu; }}>
                  {#if !picks.length}Tags<Icon name="chevron" size={12} />{:else}<Icon name="plus" size={13} stroke={2.2} />{/if}
                </button>
              </span>
              {#if tagMenu}
                <!-- Stays open so several tags can be ticked. -->
                <div class="menu" role="group" aria-label="Filter by tag">
                  {#each tags as t (t)}
                    <button type="button" class:on={picks.includes(t)} aria-pressed={picks.includes(t)} onmousedown={(ev) => ev.preventDefault()} onclick={() => (picks = picks.includes(t) ? picks.filter((x) => x !== t) : [...picks, t])}><span class="tag" style:--t={tagColor(t)}>{t}</span>{#if picks.includes(t)}<Icon name="check" size={14} />{/if}</button>
                  {/each}
                </div>
              {/if}
            </div>
          {/if}
          <span class="seg" role="tablist" aria-label="Show">
            <button type="button" role="tab" aria-selected={!showAll} class:on={!showAll} aria-label="Recent" data-tip="Recent" onclick={() => { recentOnly = true; picks = []; }}><Icon name="history" size={14} /></button>
            <button type="button" role="tab" aria-selected={showAll} class:on={showAll} aria-label="All connections" data-tip="All ({conns.length})" onclick={() => { recentOnly = false; picks = []; }}><Icon name="grid" size={14} /></button>
          </span>
          </label>
        </div>
      {/if}

      <div class="body list" class:tree={grouped} id="start-list" bind:this={listEl} role="listbox" aria-label="Connections" aria-live="polite">
        {#each groups as g (g.key)}
        <section class="group" class:card={grouped}>
        {#each g.items as { c, i } (c.id)}
          {@const live = openIds.includes(c.id)}
          {#each heads(i) as h (h.p)}
            <button type="button" class="folder" style:--d={h.d} aria-expanded={opened.includes(h.p)} onclick={() => fold(h.p)}>
              <span class="tw"><Icon name="chevron" size={14} class={opened.includes(h.p) ? '' : 'shut'} /></span><span class="ftile"><Icon name="folder" size={16} stroke={1.8} /></span><b>{h.name}</b><span class="meta">{#if subs(h.p)}<span>{subs(h.p)} {subs(h.p) === 1 ? 'folder' : 'folders'}</span>{/if}<span>{inside(h.p)} {inside(h.p) === 1 ? 'connection' : 'connections'}</span></span>
            </button>
          {/each}
          {#if list.includes(c)}
            <div class="row" role="presentation" style:--d={grouped ? segs(c).length : 0} class:on={c.id === picked} style:--k={kindColor(kindOf(c.kind))} onmouseleave={() => (armed = null)}>
              <button type="button" role="option" class="conn" aria-selected={c.id === picked}
                disabled={!!connecting && connecting !== c.id} aria-busy={connecting === c.id}
                onmousemove={() => (picked = c.id)} onclick={() => open(c.id)}>
                <span class="id">{#if grouped}<span class="dbi" style:color={kindColor(kindOf(c.kind))}><Icon name="database" size={17} stroke={1.8} /></span>{:else}<span class="logo"><Badge kind={c.kind} /></span>{/if}
                <span class="txt">
                  <b class="ellipsis">{c.name}</b>
                  <span class="where ellipsis" title={c.kind || c.driver}>{isFile(c.driver) ? c.database : `${hostOf(c)}${c.database ? ` / ${c.database}` : ''}`}</span>
                </span></span>
                <span class="foot">
                  {#if connecting === c.id}
                    <span class="status" role="status"><Icon name="loader" size={13} class="spin" />Connecting…</span>
                  {:else}
                    {#if live}<span class="pill"><i></i>Connected</span>{:else}<time>{c.last_used ? ago(c.last_used) : 'Never opened'}</time>{/if}
                  {/if}
                  <span class="tags">{#each c.tags as t (t)}<span class="tag" style:--t={tagColor(t)}>{t}</span>{/each}</span>
                </span>
              </button>
              <span class="tools">
                <button type="button" class="edit" aria-label="Edit {c.name}" data-tip="Edit" onclick={() => onedit(c)}><Icon name="edit" size={14} /></button>
                <button type="button" class="del" class:armed={armed === c.id} aria-label="Delete {c.name}" data-tip={armed === c.id ? '' : 'Delete'} onclick={() => { if (armed === c.id) { armed = null; ondelete(c); } else armed = c.id; }}>{#if armed === c.id}Delete?{:else}<Icon name="trash" size={14} />{/if}</button>
              </span>
            </div>
          {/if}
        {/each}
        </section>
        {:else}
          <div class="none">
            {#if conns.length}
              <p>No connection matches{q.trim() ? ` “${q.trim()}”` : ''}{picks.length ? ` in ${picks.join(', ')}` : ''}.</p>
              <p class="sub"><button class="link" onclick={() => { q = ''; picks = []; }}>Clear filters</button> or <button class="link" onclick={onnew}>add a new connection</button></p>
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
        <button onclick={onnew}><Icon name="plus" size={14} stroke={2.4} />New connection<kbd>{keys('⌘N')}</kbd></button>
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
        <span class="theme"><ThemeToggle compact /></span>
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

  /* Right side: a tinted page with white cards on it. Content is capped so wide windows don't stretch the grid. */
  .side { position: relative; display: flex; flex-direction: column; min-width: 0; min-height: 0; background: var(--sunken); border-left: 1px solid var(--border-soft); }
  .launcher { flex: 1; min-height: 0; width: 100%; display: flex; flex-direction: column; }

  .top { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 24px 20px 0; }
  .top .stats { display: flex; align-items: center; gap: 10px; margin: 0; }
  .top p { margin: 4px 0 0; font-size: 13px; color: var(--text-3); }
  .top h2 { margin: 0; font-size: 22px; font-weight: 700; letter-spacing: -0.025em; }
  footer { flex: none; display: flex; align-items: center; gap: 6px; min-height: 52px; padding: 0 20px; border-top: 1px solid var(--hover); background: var(--hover); }
  footer button { display: flex; align-items: center; gap: 7px; height: 30px; padding: 0 9px; border: 0; border-radius: 8px; background: none; color: var(--text-2); font: inherit; font-size: 12.5px; cursor: pointer; }
  footer button:hover { background: var(--hover); color: var(--text); }
  footer button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  footer :global(svg) { color: var(--text-3); }
  footer .theme { margin-left: auto; display: flex; }
  /* .menu (app.css) drops downwards; the footer's has to open upwards. */
  footer .menu { top: auto; right: auto; bottom: calc(100% + 6px); left: 0; min-width: 230px; }
  .menu small { font-size: 11px; color: var(--text-3); }

  .filters { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 12px; padding: 16px 20px 6px; }
  .search {
    flex: 1 1 100%; min-width: 0; display: flex; align-items: center; gap: 10px; height: 44px; padding: 0 5px 0 18px; border: 1px solid var(--border); border-radius: 999px;
    background: var(--surface); color: var(--text-3);
  }
  .search:focus-within { border-color: var(--accent); box-shadow: 0 0 0 3px var(--glow); }
  .search input { flex: 1; min-width: 0; height: 100%; border: 0; outline: none; background: none; color: var(--text); font: inherit; font-size: 14.5px; }
  .search input::placeholder { color: var(--text-3); }
  .clear { flex: none; display: grid; place-items: center; width: 18px; height: 18px; border: 0; border-radius: 50%; background: var(--text-3); color: var(--surface); cursor: pointer; }
  .clear:hover { background: var(--text-2); }

  /* Recent | All | Folders */
  .seg { flex: none; display: flex; padding: 3px; border-radius: 999px; background: var(--hover); }
  .seg button {
    display: flex; align-items: center; gap: 6px; justify-content: center; width: 34px; height: 28px; padding: 0; border: 0; border-radius: 999px;
    background: none; color: var(--text-2); font: inherit; font-size: 12.5px; font-weight: 500; cursor: pointer;
  }
  .seg button:hover { color: var(--text); }
  .seg button.on { background: var(--surface); color: var(--text); font-weight: 600; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12), 0 0 0 0.5px rgba(0, 0, 0, 0.06); }
  :global([data-theme='dark']) .seg button.on { background: color-mix(in srgb, var(--text) 16%, var(--surface)); box-shadow: none; }
  .seg button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .foot .tag { font-size: 9px; padding: 1px 6px; letter-spacing: 0.05em; }
  .search .menu-wrap { margin-right: 6px; }
  .tagbtn { display: flex; align-items: center; gap: 4px; height: 30px; }
  .tagbtn .trig { display: flex; align-items: center; gap: 6px; height: 30px; padding: 0 12px; border: 0; border-radius: 999px; background: none; color: var(--text-2); font: inherit; font-size: 13px; cursor: pointer; }
  .tagbtn .trig:hover { background: var(--hover); color: var(--text); }
  .tagbtn.on .trig { width: 26px; height: 26px; padding: 0; justify-content: center; color: var(--text-3); }
  .tagbtn .trig:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .tag.chip { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; padding: 3px 4px 3px 9px; }
  .tag.chip .cx { display: grid; place-items: center; width: 14px; height: 14px; padding: 0; border: 0; border-radius: 50%; background: none; color: inherit; opacity: 0.6; cursor: pointer; }
  .tag.chip .cx:hover { opacity: 1; background: color-mix(in srgb, var(--t) 22%, transparent); }
  .search .menu .tag { font-size: 10px; }


  .body { flex: 1; min-height: 0; overflow-y: auto; display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); grid-auto-rows: min-content; gap: 12px; align-content: start; padding: 10px 20px 20px; }

  /* Recent: one connection per line */
  .body.list { grid-template-columns: 1fr; gap: 8px; }
  .list .conn { flex-direction: row; align-items: center; gap: 16px; min-height: 64px; padding: 10px 16px; }
  .list .id { flex: 1; padding-right: 0; }
  .list .foot { margin-top: 0; flex: none; gap: 16px; }
  .list .tools { top: 50%; transform: translateY(-50%); }

  /* Folder tree: each top-level folder is one soft card holding its connections (and sub-folders), so the groups read at a glance.
     Folders get an orange tile, connections a tile in their database's colour; children step in by the chevron's width. */
  .body.tree { gap: 0; }
  .group:not(.card) { display: contents; }
  /* The groups stack into one white panel, a hairline between them. */
  .group.card { display: flex; flex-direction: column; gap: 4px; padding: 3px 6px; border: solid var(--border-soft); border-width: 0 1px; background: var(--surface); }
  .group.card:first-child { padding-top: 6px; border-top-width: 1px; border-radius: 16px 16px 0 0; }
  .group.card:last-child { padding-bottom: 6px; border-bottom-width: 1px; border-radius: 0 0 16px 16px; }
  .group.card:only-child { border-radius: 16px; }
  .group.card + .group.card::before { content: ''; height: 1px; margin: 0 6px 1px; background: var(--border-soft); }
  .tree .row { margin-left: calc(var(--d, 0) * 26px); }
  .tree .conn { min-height: 44px; padding: 3px 10px; gap: 12px; border-color: transparent; border-radius: 10px; background: none; }
  .tree .txt { flex-direction: row; align-items: baseline; gap: 10px; }
  .tree .txt b { font-size: 14.5px; font-weight: 500; }
  .tree .where { font-size: 12px; }
  .tree .row.on:hover .conn, .launcher.nav .tree .row.on .conn { border-color: transparent; background: var(--hover); box-shadow: none; }
  .tree .tools { top: 50%; background: var(--hover); }
  .dbi { flex: none; display: grid; place-items: center; width: 28px; height: 28px; border-radius: 8px; background: color-mix(in srgb, currentColor 12%, transparent); }
  .folder { display: flex; align-items: center; gap: 8px; width: 100%; height: 46px; padding: 0 12px 0 calc(6px + var(--d, 0) * 26px); border: 0; border-radius: 10px; background: none; font: inherit; color: var(--text); cursor: pointer; }
  .folder:hover { background: var(--hover); }
  .folder:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .folder .tw { flex: none; display: grid; place-items: center; width: 20px; height: 20px; color: var(--text-3); }
  .folder :global(.shut) { transform: rotate(-90deg); }
  .ftile { flex: none; display: grid; place-items: center; width: 28px; height: 28px; border-radius: 8px; background: color-mix(in srgb, var(--bolt) 16%, transparent); color: color-mix(in srgb, var(--bolt) 85%, var(--text)); }
  .folder b { font-size: 15px; font-weight: 650; letter-spacing: -0.01em; }
  .folder .meta { margin-left: auto; display: flex; gap: 14px; font-size: 12px; color: var(--text-3); font-variant-numeric: tabular-nums; }

  /* Card: logo (green dot when still connected), name and where, then last used and tags. Picked takes the database's brand colour. */
  .row { position: relative; display: flex; }
  .conn {
    flex: 1; min-width: 0; display: flex; flex-direction: column; align-items: stretch; gap: 10px; min-height: 92px; padding: 12px 14px;
    border: 1px solid var(--border-soft); border-radius: 14px; background: var(--surface); color: var(--text); font: inherit; text-align: left; cursor: pointer;
    transition: border-color 0.12s, box-shadow 0.12s;
  }
  .row.on:hover .conn, .launcher.nav .row.on .conn { border-color: color-mix(in srgb, var(--k) 55%, var(--border)); box-shadow: 0 8px 22px -10px color-mix(in srgb, var(--k) 45%, transparent); }
  .conn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .conn:disabled { opacity: 0.45; }
  .logo { position: relative; flex: none; display: flex; width: max-content; }
  .logo :global(.badge) { width: 30px; height: 30px; border-radius: 9px; font-size: 11px; }
  .id { display: flex; align-items: center; gap: 10px; min-width: 0; padding-right: 22px; } /* room for the edit pencil */
  .txt { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .txt b { font-size: 13.5px; font-weight: 600; letter-spacing: -0.01em; }
  .where { font-size: 11.5px; color: var(--text-3); }
  .foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: auto; min-width: 0; }
  .tags { display: flex; gap: 4px; min-width: 0; overflow: hidden; }
  time { flex: none; font-size: 12px; color: var(--text-3); }
  .pill { display: inline-flex; align-items: center; gap: 6px; padding: 2px 8px 2px 7px; border-radius: 999px; background: color-mix(in srgb, var(--ok) 14%, transparent); color: var(--ok); font-size: 11.5px; font-weight: 600; }
  .pill i { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
  .status { display: flex; align-items: center; gap: 5px; font-size: 12px; font-weight: 500; color: var(--k); }
  /* Edit and delete appear over the card on hover; delete needs a second click. */
  .tools { position: absolute; top: 8px; right: 8px; display: flex; gap: 2px; padding: 2px; border-radius: 10px; background: var(--surface); opacity: 0; }
  .row:hover .tools, .tools:focus-within, .tools:has(.armed) { opacity: 1; }
  .tools button { display: grid; place-items: center; min-width: 28px; height: 28px; border: 0; border-radius: 8px; background: none; color: var(--text-3); font: inherit; cursor: pointer; }
  .edit:hover { background: var(--hover); color: var(--accent); }
  .del:hover { background: var(--hover); color: var(--danger); }
  .del.armed { padding: 0 9px; background: var(--danger); color: #fff; font-size: 12px; font-weight: 600; }
  .tools button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }

  .none { grid-column: 1 / -1; min-height: 340px; display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 0 32px; text-align: center; }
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

  kbd { display: inline-grid; place-items: center; min-width: 20px; height: 20px; padding: 0 5px; border-radius: 5px; background: var(--hover); color: var(--text-3); font: 500 11px -apple-system, system-ui, sans-serif; }

  .error { flex: none; margin: 0; padding: 10px 20px; font-size: 12.5px; color: var(--danger); border-top: 1px solid var(--border-soft); background: var(--surface); }

</style>
