<script lang="ts">
  // Start screen: brand panel on the left; on the right a search over saved connections.
  // Recent connections by default; All connections (footer) swaps in every saved one, with tag chips to filter.
  // Search always looks through all of them. ↑/↓ move, Enter opens (⌘1–⌘9 too, unlabelled), the pencil (hover) edits.
  // Pasting a connection URL here skips the search and opens New connection filled in from it.
  import { keys, mod, vault } from '../lib/platform';
  import Icon from '../components/icons/Icon.svelte';
  import type { Conn } from '../lib/api';
  import { ago, hostPort, kindColor, kindOf, parseUrl, tagColor, type Prefill } from '../lib/kinds';
  import Badge from '../components/shared/Badge.svelte';
  import ThemeToggle from '../components/shared/ThemeToggle.svelte';
  import { getVersion } from '@tauri-apps/api/app';
  import { isDesktop } from '../lib/api';
  import { allTags } from '../lib/tags.svelte';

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
  const SUPPORTED = ['PostgreSQL', 'MySQL', 'MariaDB', 'SQLite', 'MongoDB', 'Neo4j', 'Supabase'];
  if (isDesktop) getVersion().then((v) => (version = v), () => {});

  let tag = $state('All');
  let showAll = $state(false);
  const RECENT = 6;
  const tags = $derived(allTags(conns.flatMap((c) => c.tags)).filter((t) => conns.some((c) => c.tags.includes(t))));
  const list = $derived(
    q.trim() || showAll
      ? conns.filter(
          (c) => (!showAll || tag === 'All' || c.tags.includes(tag))
            && (!q.trim() || `${c.name} ${c.kind} ${c.host} ${c.database} ${c.tags.join(' ')}`.toLowerCase().includes(q.trim().toLowerCase())),
        )
      : conns.slice(0, RECENT),
  );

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
<main class="welcome">
  <aside class="hero brand-panel" data-tauri-drag-region>
    <div class="hero-in">
      <img src="/icon.png" width="104" height="104" alt="" />
      <h1>QueryDB {#if version}<span class="ver">{version}</span>{/if}</h1>
      <p>A fast, native database client. Browse tables, run queries and edit rows on all your servers.</p>
      <div class="works">
        <ul class="dbs" aria-label="Works with">
          {#each SUPPORTED as k (k)}<li title={k}><Badge kind={k} /></li>{/each}
        </ul>
      </div>
    </div>
    <p class="safe"><Icon name="lock" size={11} />Passwords stay in your {vault}.</p>
  </aside>

  <section class="side">
    <div class="launcher">
      <!-- Search (a filled field); below, a Recent | All segmented control and tag filters. -->
      <!-- Search bar edge to edge, with the Recent | All switch inside it on the right. Tag filters below, on All only. -->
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
            {#if conns.length}
              <span class="seg" role="tablist" aria-label="Show">
                <button type="button" role="tab" aria-selected={!showAll} class:on={!showAll} onclick={() => { showAll = false; tag = 'All'; }}>Recent</button>
                <button type="button" role="tab" aria-selected={showAll} class:on={showAll} onclick={() => { showAll = true; tag = 'All'; }}>All <small>{conns.length}</small></button>
              </span>
            {/if}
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

      <div class="body" id="start-list" bind:this={listEl} role="listbox" aria-label="Connections" aria-live="polite">
          {#each list as c, i (c.id)}
            {@const live = openIds.includes(c.id)}
            <div class="row" class:on={c.id === picked} style:--k={kindColor(kindOf(c.kind))}>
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
                    <span class="where ellipsis" title={c.kind || c.driver}>{c.driver === 'sqlite' ? c.database : `${hostPort(c)}${c.database ? ` / ${c.database}` : ''}`}</span>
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
          {:else}
            <div class="none">
              {#if conns.length}
                <p>No connection matches{q.trim() ? ` “${q.trim()}”` : ''}{tag !== 'All' ? ` in ${tag}` : ''}.</p>
                <p class="sub"><button class="link" onclick={() => { q = ''; tag = 'All'; }}>Clear filters</button> or <button class="link" onclick={onnew}>add a new connection</button></p>
              {:else}
                <p>No connections yet.</p>
                <p class="sub"><button class="link" onclick={onnew}>Add your first connection</button></p>
              {/if}
            </div>
          {/each}
      </div>

      {#if error}<p class="error sel-text" role="alert">{error}</p>{/if}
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
    </div>
  </section>
</main>

<style>
  .welcome {
    --bolt: #f5a524; /* the lightning bolt from the app icon */
    flex: 1; min-width: 0; display: grid; grid-template-columns: minmax(280px, 42%) minmax(0, 1fr); background: var(--surface);
  }

  /* Colours come from .brand-panel (app.css), shared with the Connections page. */
  /* Centred, sitting a little above the middle: a Mac about-box, not a landing page. */
  .hero { position: relative; display: flex; flex-direction: column; min-width: 0; padding: 56px 32px 14px; text-align: center; }
  .hero-in { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; padding-bottom: 24px; }
  .hero img { display: block; filter: drop-shadow(0 10px 22px rgba(0, 0, 0, 0.22)); }
  h1 { display: flex; flex-direction: column; align-items: center; gap: 8px; margin: 14px 0 0; font-size: 30px; font-weight: 700; letter-spacing: -0.035em; color: var(--h-text); }
  .ver { font-size: 12px; font-weight: 500; letter-spacing: 0; padding: 2px 7px; border-radius: 6px; background: var(--h-chip); color: var(--h-faint); box-shadow: 0 0 0 1px var(--border-soft); font-variant-numeric: tabular-nums; }
  :global([data-theme='dark']) .ver { background: rgba(255, 255, 255, 0.1); box-shadow: none; }
  .hero p { max-width: 270px; margin: 14px 0 0; font-size: 14px; line-height: 1.55; color: var(--h-soft); }
  .works { margin-top: 28px; }
  /* What we connect to: one row of the same badges as the New connection tiles. */
  .dbs { display: flex; justify-content: center; gap: 8px; margin: 0; padding: 0; list-style: none; }
  .dbs :global(.badge) { width: 34px; height: 34px; border-radius: 10px; font-size: 11px; }
  .hero .safe { display: flex; align-items: center; justify-content: center; max-width: none; gap: 6px; min-height: 32px; margin: 0; font-size: 10.5px; color: var(--h-faint); }
  footer .theme { margin-left: auto; display: flex; }
  :global(html[data-os='other']) .hero { padding-top: 32px; }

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
