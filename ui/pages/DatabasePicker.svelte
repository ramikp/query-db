<script lang="ts">
  import Icon from '../components/icons/Icon.svelte';
  import { CATEGORIES, KINDS } from '../lib/kinds';
  import Badge from '../components/shared/Badge.svelte';
  import ThemeToggle from '../components/shared/ThemeToggle.svelte';

  // Step 1 of a new connection. Picking a database opens the details in a dialog over this page.
  let { onpick, onclose }: { onpick: (kind: string) => void; onclose: () => void } = $props();

  let q = $state('');
  let cat = $state<string>('All');
  // Categories hold what can be connected to today; everything without a driver sits under "Coming soon".
  const SOON = 'Coming soon';
  const group = (x: (typeof KINDS)[number]) => (x.driver ? x.cat : SOON);
  const count = (c: string) => KINDS.filter((x) => (c === 'All' ? x.driver : group(x) === c)).length;
  const chips = ['All', ...CATEGORIES.filter(count), SOON];
  // "All" leaves out Coming soon, except while searching, so a planned database can still be found.
  const sections = $derived(
    [...CATEGORIES, SOON]
      .filter((c) => (cat === 'All' ? c !== SOON || q.trim() : c === cat))
      .map((c) => ({ name: c, items: KINDS.filter((x) => group(x) === c && x.label.toLowerCase().includes(q.trim().toLowerCase())) }))
      .filter((s) => s.items.length),
  );
</script>

<div class="picker">
  <div class="top">
    <nav class="column crumbs" aria-label="Breadcrumb">
      <button class="back" onclick={onclose}><Icon name="back" size={14} stroke={2.2} />Back</button>
    </nav>
  </div>

  <div class="scroll">
    <div class="column">
      <div class="pick-head">
        <div>
          <h1>Choose a database</h1>
          <p class="sub">{count('All')} databases ready to connect today, more coming soon. The form adapts to the one you pick.</p>
        </div>
        <label class="search">
          <Icon name="search" />
          <!-- svelte-ignore a11y_autofocus -->
          <input bind:value={q} placeholder="Search databases" aria-label="Search databases" autofocus />
        </label>
      </div>

      <div class="cats" role="group" aria-label="Category">
        {#each chips as c (c)}
          <button class:on={c === cat} aria-pressed={c === cat} onclick={() => (cat = c)}>{c} <span>{count(c)}</span></button>
        {/each}
      </div>

      {#each sections as s (s.name)}
        <section class="cat">
          <h2>{s.name}</h2>
          <div class="tiles">
            {#each s.items as x (x.label)}
              <button class="tile" class:soon={!x.driver} disabled={!x.driver} onclick={() => onpick(x.label)}>
                <Badge kind={x.label} />
                <span class="tile-text">
                  <span class="tile-name">{x.label}</span>
                  <span class="tile-sub">{x.driver ? (x.port ? `Default port ${x.port}` : x.sub) : 'Coming soon'}</span>
                </span>
              </button>
            {/each}
          </div>
        </section>
      {:else}
        <p class="none">No database matches “{q}”. <button onclick={() => { q = ''; cat = 'All'; }}>Clear search</button></p>
      {/each}
    </div>
  </div>

  <footer>
    <div class="column foot-row">
      <span>Not listed? Services built on PostgreSQL or MySQL work with those options.</span>
      <ThemeToggle />
    </div>
  </footer>
</div>

<style>
  .picker { flex: 1; min-width: 0; display: flex; flex-direction: column; background: var(--bg); }
  .column { width: 100%; max-width: 1120px; margin: 0 auto; }
  .top { padding: 42px 40px 12px; }
  .crumbs { display: flex; align-items: center; gap: 6px; min-height: 30px; font-size: 13px; color: var(--text-3); }
  .back { display: inline-flex; align-items: center; gap: 4px; height: 30px; margin-left: -6px; padding: 0 6px; border: 0; border-radius: 999px; background: none; color: var(--text-2); font: inherit; font-size: 13px; cursor: pointer; }
  .back:hover { background: var(--hover); color: var(--text); }

  .scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 8px 40px 28px; }
  h1 { font-family: "SF Pro Display", -apple-system, system-ui, sans-serif; font-size: 28px; font-weight: 700; letter-spacing: -0.035em; }
  .sub { margin: 6px 0 0; font-size: 14px; color: var(--text-2); }
  .pick-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 24px; flex-wrap: wrap; }
  .search { display: flex; align-items: center; gap: 8px; width: 300px; height: 38px; padding: 0 12px; border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--text-3); }
  .search:focus-within { border-color: var(--accent); box-shadow: 0 0 0 3px var(--focus); }
  .search input { flex: 1; min-width: 0; border: 0; outline: none; background: none; font: inherit; font-size: 13.5px; color: var(--text); }
  .cats { display: flex; flex-wrap: wrap; gap: 8px; margin: 22px 0 6px; }
  .cats button { height: 32px; padding: 0 14px; border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--text); font: inherit; font-size: 13px; cursor: pointer; }
  .cats button:hover { border-color: var(--text-3); }
  .cats button.on { background: var(--ink); border-color: var(--ink); color: var(--ink-text); }
  .cats span { margin-left: 3px; opacity: 0.55; font-variant-numeric: tabular-nums; }
  .cat h2 { margin: 26px 0 10px; font-size: 12px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--text-2); }
  .tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 12px; }
  .tile {
    display: flex; align-items: center; gap: 12px; min-width: 0;
    padding: 12px 14px; border: 1px solid var(--border); border-radius: 16px;
    background: var(--surface); color: var(--text); font: inherit; text-align: left; cursor: pointer;
    transition: border-color 0.12s, box-shadow 0.12s;
  }
  .tile:hover:not(:disabled) { border-color: var(--accent); box-shadow: 0 2px 12px var(--glow); }
  .tile :global(.badge) { width: 38px; height: 38px; border-radius: 10px; font-size: 12px; }
  .tile-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .tile-name { font-size: 13.5px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .tile-sub { font-size: 12px; color: var(--text-3); }
  .tile.soon { cursor: default; background: transparent; border-style: dashed; }
  .tile.soon :global(.badge) { filter: grayscale(1); opacity: 0.55; }
  .tile.soon .tile-name { color: var(--text-2); }
  .none { margin: 32px 0; color: var(--text-3); }
  .none button { border: 0; background: none; color: var(--accent); font: inherit; cursor: pointer; }

  footer { padding: 12px 40px; border-top: 1px solid var(--border); font-size: 12.5px; color: var(--text-3); }
  .foot-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }

  @media (max-width: 760px) {
    .top, .scroll, footer { padding-left: 22px; padding-right: 22px; }
  }
</style>
