<script lang="ts">
  // Query history / saved queries: a panel docked right of the sheet (the header's history button toggles it, and it stays
  // open while you work). Search, grouped by day, star to save, click to reopen in a query tab.
  // History also lists what the app ran for you (grid edits, dialogs, new tables), labelled with the change.
  import type { Hist } from '../../lib/history.svelte';
  import { ws } from '../../lib/workspace.svelte';
  import { storeError } from '../../lib/store';
  import { dayLabel, duration } from '../../lib/kinds';
  import { highlight } from '../../lib/sql';
  import Icon from '../icons/Icon.svelte';

  const hist = $derived(ws.hist);

  let copied = $state<string | null>(null); // the query just copied: its icon is a tick for a moment
  let timer: ReturnType<typeof setTimeout>;
  function copy(sql: string) {
    navigator.clipboard.writeText(sql).then(() => {
      copied = sql;
      clearTimeout(timer);
      timer = setTimeout(() => (copied = null), 1200);
    }, () => {});
  }

  let q = $state('');
  let tab = $state<'history' | 'saved'>('history');
  const list = $derived(tab === 'history' ? hist.history : hist.saved);

  /** Filtered by the search, grouped per day (Today, Yesterday, then DD-MM-YYYY) (newest first). */
  const days = $derived.by(() => {
    const out: { day: string; items: Hist[] }[] = [];
    for (const h of list) {
      if (q && !`${h.sql}
${h.what ?? ''}`.toLowerCase().includes(q.toLowerCase())) continue;
      const day = dayLabel(h.at);
      if (out.at(-1)?.day !== day) out.push({ day, items: [] });
      out.at(-1)!.items.push(h);
    }
    return out;
  });
  /** "19:31": 24-hour local time; the day is in the group heading. */
  const when = (secs: number) => new Date(secs * 1000).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
</script>

<aside id="hist-panel" class="panel" aria-label="Query history">
  <div class="head">
    <div class="seg" role="tablist" aria-label="History or saved">
      <button role="tab" aria-selected={tab === 'history'} class:on={tab === 'history'} onclick={() => (tab = 'history')}>History <span>{hist.history.length}</span></button>
      <button role="tab" aria-selected={tab === 'saved'} class:on={tab === 'saved'} onclick={() => (tab = 'saved')}>Saved <span>{hist.saved.length}</span></button>
    </div>
    <span class="gap"></span>
    {#if tab === 'history' && list.length}<button class="clear" onclick={() => hist.clear()}>Clear</button>{/if}
    <button class="x" onclick={() => (ws.histOpen = false)} aria-label="Close history" data-tip="Close" data-tip-pos="end"><Icon name="close" stroke={2.2} /></button>
  </div>
  <label class="search">
    <Icon name="search" size={14} />
    <input bind:value={q} placeholder="Search {tab}" aria-label="Search {tab}" spellcheck="false" />
  </label>
  {#if storeError()}<p class="unsaved" role="alert">{storeError()}</p>{/if}
  <div class="list">
    {#each days as g, i (g.day)}
      <!-- ponytail: native <details> accordion; the newest group starts open, all open while searching -->
      <details open={i === 0 || !!q}>
      <summary class="day"><Icon name="chevron" size={12} stroke={2.2} />{g.day}<span>{g.items.length}</span></summary>
      {#each g.items as h (h.sql)}
        {@const star = hist.isSaved(h.sql)}
        <div class="row">
          <button class="item" onclick={() => ws.reopen(h.sql)} title="Open in a query tab">
            <span class="meta">{when(h.at)}{#if h.what} · <b class:bad={!h.ok}>{h.what}</b>{/if}{#if h.ms != null} · {duration(h.ms)}{/if}</span>
            <code class="mono sql">{@html highlight(h.sql)}</code>
            {#if h.what}<span class="info" class:bad={!h.ok}>{h.ok ? h.info : `Failed: ${h.info}`}</span>{/if}
          </button>
          <button class="star copy" aria-label="Copy query" data-tip={copied === h.sql ? 'Copied' : 'Copy'} data-tip-pos="end" onclick={() => copy(h.sql)}>
            <Icon name={copied === h.sql ? 'check' : 'copy'} />
          </button>
          <button class="star" class:on={star} aria-pressed={star} aria-label={star ? 'Remove from saved' : 'Save query'} data-tip={star ? 'Unsave' : 'Save'} data-tip-pos="end" onclick={() => hist.toggleSave(h)}>
            <Icon name={star ? 'starSolid' : 'star'} />
          </button>
        </div>
      {/each}
      </details>
    {:else}
      <div class="empty">
        <Icon name="history" size={28} stroke={1.6} />
        {q ? `Nothing matches “${q}”` : tab === 'saved' ? 'Star a query in History to keep it here.' : `Queries you run on ${ws.conn.name} show up here.`}
      </div>
    {/each}
  </div>
</aside>

<style>
  /* Docked panel: same shell as the sidebar (white, rounded, bordered); only its list scrolls. */
  .panel {
    flex: 0 0 320px; max-width: 40%; min-width: 0; min-height: 0; display: flex; flex-direction: column; overflow: hidden;
    border: 1px solid var(--border); border-radius: 18px; background: var(--surface); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.03);
    animation: dock 0.18s cubic-bezier(.2, .8, .2, 1);
  }
  @keyframes dock { from { opacity: 0; transform: translateX(12px); } }


  /* Header (History / Saved, Clear, close) and the flush search band under it, like the sidebar's. */
  .head { flex: none; display: flex; align-items: center; gap: 6px; height: 44px; padding: 0 8px 0 10px; border-bottom: 1px solid var(--border-soft); }
  .seg span { margin-left: 5px; font-size: 11px; color: var(--text-3); font-variant-numeric: tabular-nums; }
  .gap { flex: 1; }
  .clear { height: 26px; padding: 0 10px; border: 0; border-radius: 999px; background: none; color: var(--text-3); font: inherit; font-size: 12px; cursor: pointer; }
  .clear:hover { background: color-mix(in srgb, var(--danger) 10%, transparent); color: var(--danger); }
  .x { display: grid; place-items: center; width: 28px; height: 28px; border: 0; border-radius: 999px; background: none; color: var(--text-2); cursor: pointer; }
  .x:hover { background: var(--hover); color: var(--text); }
  .search { flex: none; display: flex; align-items: center; gap: 8px; height: 40px; padding: 0 14px; border-bottom: 1px solid var(--border-soft); color: var(--text-3); }
  .search:focus-within { color: var(--accent); }
  .search input { flex: 1; min-width: 0; border: 0; outline: none; background: none; font: inherit; font-size: 13px; color: var(--text); }
  .search input::placeholder { color: var(--text-3); }

  .unsaved { margin: 0; padding: 8px 14px; font-size: 11.5px; color: var(--danger); }
  .list { flex: 1; min-height: 0; overflow-x: hidden; overflow-y: auto; overscroll-behavior: contain; padding: 0 8px 12px; }
  .day {
    position: sticky; top: 0; z-index: 1; display: flex; align-items: center; gap: 6px; padding: 12px 8px 6px; background: var(--surface);
    font-size: 11px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--text-3);
    list-style: none; cursor: pointer; user-select: none;
  }
  .day::-webkit-details-marker { display: none; }
  .day:hover { color: var(--text-2); }
  .day :global(svg) { transform: rotate(-90deg); transition: transform 0.15s; }
  details[open] > .day :global(svg) { transform: none; }
  .day span { margin-left: auto; font-weight: 500; letter-spacing: 0; font-variant-numeric: tabular-nums; }

  /* One query: time and run time, then its SQL. No card: spacing separates entries; hover tints the row. */
  .row { position: relative; }
  .item {
    display: flex; flex-direction: column; gap: 2px; width: 100%; padding: 8px 60px 8px 8px;
    border: 0; border-radius: 8px; background: none;
    color: var(--text); font: inherit; text-align: left; cursor: pointer; transition: background 0.12s;
  }
  .item:hover { background: var(--row-hover); }
  .row + .row::before { content: ''; position: absolute; top: 0; left: 8px; right: 8px; border-top: 1px solid var(--border-soft); }
  .row:hover::before, .row:hover + .row::before { opacity: 0; } /* hide the lines touching the hovered row */
  .meta { font-size: 11px; color: var(--text-3); font-variant-numeric: tabular-nums; }
  .meta b { font-weight: 600; color: var(--text-2); }
  .info { font-size: 11px; color: var(--text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .meta b.bad, .info.bad { color: var(--danger); }
  .sql {
    display: -webkit-box; -webkit-line-clamp: 3; line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden;
    font-size: 12px; line-height: 1.5; white-space: pre-wrap; word-break: break-word;
  }
  .sql :global(.kw) { color: var(--kw); }
  .sql :global(.fn) { color: var(--fn); }
  .sql :global(.str) { color: var(--str); }
  .sql :global(.num) { color: var(--accent); }
  .sql :global(.com) { color: var(--text-3); }
  .star { position: absolute; top: 2px; right: 2px; display: grid; place-items: center; width: 28px; height: 28px; border: 0; border-radius: 999px; background: none; color: var(--text-3); cursor: pointer; opacity: 0; }
  .star.copy { right: 30px; }
  .row:hover .star, .star.on, .star:focus-visible { opacity: 1; }
  .star:hover { background: var(--hover); color: var(--text); }
  .star.on { color: #f5a524; }
  .empty { display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 56px 24px; text-align: center; font-size: 13px; line-height: 1.5; color: var(--text-3); }
  @media (prefers-reduced-motion: reduce) { .panel { animation: none; } }
</style>
