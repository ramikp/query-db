<script lang="ts">
  import { openModal } from '../lib/dialog';
  import Icon from '../components/icons/Icon.svelte';
  import { CATEGORIES, KINDS } from '../lib/kinds';
  import Badge from '../components/shared/Badge.svelte';

  // Step 1 of a new connection, as a modal over the current page. Picking a database opens step 2 (the details dialog).
  let { onpick, onclose }: { onpick: (kind: string) => void; onclose: () => void } = $props();

  let dlg = $state<HTMLDialogElement>();
  $effect(() => openModal(dlg));
  let q = $state('');
  let cat = $state<string>('All');
  type K = (typeof KINDS)[number];
  // Categories hold what can be connected to today; everything without a driver sits under "Coming soon".
  const SOON = 'Coming soon';
  const group = (x: K) => (x.driver ? x.cat : SOON);
  const count = (c: string) => KINDS.filter((x) => (c === 'All' ? x.driver : group(x) === c)).length;
  const chips = $derived(['All', ...CATEGORIES.filter(count), SOON]);
  // "All" leaves out Coming soon, except while searching, so a planned database can still be found.
  const sections = $derived(
    [...CATEGORIES, SOON]
      .filter((c) => (cat === 'All' ? c !== SOON || q.trim() : c === cat))
      .map((c) => ({ name: c, items: KINDS.filter((x) => group(x) === c && x.label.toLowerCase().includes(q.trim().toLowerCase())) }))
      .filter((s) => s.items.length),
  );
</script>

<!-- Clicking outside doesn't close it (Esc and the ✕ do), so a stray click can't lose what was typed. -->
<dialog bind:this={dlg} onclose={onclose} aria-labelledby="pick-title">
  <header>
    <div class="title">
      <h2 id="pick-title">Choose a database</h2>
      <p>Pick what you want to connect to.</p>
    </div>
    <button type="button" class="x" aria-label="Close" onclick={() => dlg?.close()}><Icon name="close" size={16} /></button>
  </header>

  <div class="top">
    <label class="search">
      <Icon name="search" />
      <!-- svelte-ignore a11y_autofocus -->
      <input bind:value={q} placeholder="Search databases…" aria-label="Search databases" autofocus />
    </label>
    <div class="cats" role="group" aria-label="Category">
      {#each chips as c (c)}
        <button class:on={c === cat} aria-pressed={c === cat} onclick={() => (cat = c)}>{c} <span>{count(c)}</span></button>
      {/each}
    </div>
  </div>

  <div class="scroll">
    {#each sections as s (s.name)}
      <section>
        <h3>{s.name} <span>{s.items.length}</span></h3>
        <div class="tiles">
          {#each s.items as x (x.label)}
            <div class="cell">
              <button class="tile" class:soon={!x.driver} disabled={!x.driver} onclick={() => onpick(x.label)}>
                <Badge kind={x.label} />
                <span class="text">
                  <span class="name">{x.label}</span>
                  <span class="meta">{x.driver ? x.cat : 'Coming soon'}</span>
                </span>
              </button>
            </div>
          {/each}
        </div>
      </section>
    {:else}
      <p class="none">No database matches “{q}”. <button onclick={() => { q = ''; cat = 'All'; }}>Clear search</button></p>
    {/each}
  </div>

  <footer>
    <span>Not listed? Services built on PostgreSQL or MySQL work with those options.</span>
  </footer>
</dialog>

<style>
  dialog {
    display: flex; flex-direction: column;
    width: min(980px, calc(100vw - 48px)); height: min(760px, calc(100vh - 48px)); padding: 0; overflow: hidden;
    border: 1px solid var(--border); border-radius: 16px; background: var(--bg); color: var(--text);
    box-shadow: 0 30px 80px -20px rgba(0, 0, 0, 0.45); animation: pop 0.16s ease-out;
  }
  dialog:not([open]) { display: none; }
  dialog::backdrop { background: rgba(10, 12, 20, 0.35); backdrop-filter: blur(2px); animation: fade 0.16s ease-out; }
  @keyframes pop { from { opacity: 0; transform: translateY(6px) scale(0.98); } }
  @keyframes fade { from { opacity: 0; } }

  /* The same blue wash as the connection dialog's header. */
  header { --k: #2563eb; display: flex; align-items: center; gap: 14px; padding: 20px 18px 16px 22px; border-bottom: 1px solid var(--border); background: linear-gradient(color-mix(in srgb, var(--k) 12%, transparent), transparent), var(--surface); }
  .title { flex: 1; min-width: 0; }
  h2 { margin: 0; font-size: 17px; font-weight: 650; letter-spacing: -0.02em; }
  .title p { margin: 2px 0 0; font-size: 12px; color: var(--text-3); }
  .x { display: inline-flex; align-items: center; justify-content: center; width: 30px; height: 30px; border: 0; border-radius: 999px; background: none; color: var(--text-3); cursor: pointer; }
  .x:hover { background: var(--hover); color: var(--text); }

  .top { display: flex; flex-direction: column; }
  /* edge to edge: no side padding, border or rounding, so it reads as the top of the content area */
  .search { display: flex; align-items: center; gap: 10px; height: 46px; padding: 0 22px; border-bottom: 1px solid var(--border-soft); background: var(--surface); color: var(--text-3); }
  .search:focus-within { border-bottom-color: var(--border); } /* no heavy focus line: the caret shows where you are */
  .search input:focus-visible { outline: none; }
  .search input { flex: 1; min-width: 0; border: 0; outline: none; background: none; font: inherit; font-size: 13.5px; color: var(--text); }
  .cats { display: flex; flex-wrap: wrap; gap: 5px; padding: 8px 22px 4px; }
  .cats button { height: 24px; padding: 0 10px; border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--text); font: inherit; font-size: 11.5px; cursor: pointer; }
  .cats button:hover { border-color: var(--text-3); }
  .cats button.on { background: var(--ink); border-color: var(--ink); color: var(--ink-text); }
  .cats span { margin-left: 3px; opacity: 0.55; font-variant-numeric: tabular-nums; }

  .scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 4px 22px 18px; }
  h3 { margin: 30px 0 10px; font-size: 11.5px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: var(--text-2); }
  h3 span { margin-left: 6px; opacity: 0.6; }
  .tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 8px; }
  .cell { position: relative; display: flex; }
  .tile {
    flex: 1; display: flex; align-items: center; gap: 11px; min-width: 0; padding: 9px 12px;
    border: 1px solid var(--border); border-radius: 14px; background: var(--surface); color: var(--text); font: inherit; text-align: left; cursor: pointer;
    transition: border-color 0.12s, box-shadow 0.12s;
  }
  .tile:hover:not(:disabled) { border-color: var(--accent); box-shadow: 0 2px 12px var(--glow); }
  .tile :global(.badge) { width: 26px; height: 26px; border-radius: 7px; font-size: 9px; flex: none; }
  .text { flex: 1; display: flex; flex-direction: column; gap: 1px; min-width: 0; }
  .name { font-size: 13.5px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .meta { font-size: 11.5px; color: var(--text-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .tile.soon { cursor: default; background: transparent; border-style: dashed; }
  .tile.soon :global(.badge) { filter: grayscale(1); opacity: 0.55; }
  .tile.soon .name { color: var(--text-2); }
  .none { margin: 32px 0; color: var(--text-3); }
  .none button { border: 0; background: none; color: var(--accent); font: inherit; cursor: pointer; }

  footer { padding: 10px 22px; border-top: 1px solid var(--border); background: var(--surface); font-size: 12px; color: var(--text-3); }
</style>
