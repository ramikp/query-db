<script lang="ts">
  import { untrack } from 'svelte';
  import type { Grid } from '../../lib/api';

  let { grid, types = {}, structure = false, onend }: {
    grid: Grid;
    types?: Record<string, string>; // column → type: numeric columns align right; shown on header hover
    structure?: boolean; // Structure view: Type and Default columns look like code
    onend?: () => void; // scrolled near the bottom: load more rows
  } = $props();

  const NUM = /^(int|integer|bigint|smallint|tinyint|mediumint|serial|bigserial|numeric|decimal|real|float|double|money)/i;
  const right = $derived(grid.columns.map((c) => NUM.test(types[c] ?? '')));

  let sel = $state(0);
  let box: HTMLDivElement;

  // New result (not more rows appended to this one): select the first row and scroll back to the top.
  $effect(() => {
    grid;
    untrack(() => {
      if (!grid.rows.length) return;
      sel = 0;
      box?.scrollTo(0, 0);
    });
  });

  function onscroll() {
    if (onend && box.scrollTop + box.clientHeight > box.scrollHeight - 400) onend();
  }
</script>

<div class="scroll" bind:this={box} {onscroll}>
  {#if !grid.rows.length}
    <div class="empty">
      {grid.affected ? `${grid.affected} row${grid.affected === 1 ? '' : 's'} affected` : 'No rows'}
    </div>
  {:else}
    <table>
      <thead>
        <tr>
          <th class="n"></th>
          {#each grid.columns as c, i (i)}<th class:r={right[i]} title={types[c]}>{c}</th>{/each}
        </tr>
      </thead>
      <tbody>
        {#each grid.rows as row, i (i)}
          <tr class:sel={i === sel} onclick={() => (sel = i)}>
            <td class="n">{i + 1}</td>
            {#each row as v, j (j)}
              <td class:nul={v === null} class:r={right[j]} class:mono={structure && (j === 1 || j === 3)} class:ty-cell={structure && j === 1} title={v ?? undefined}>{v ?? 'NULL'}</td>
            {/each}
          </tr>
        {/each}
      </tbody>
    </table>
  {/if}
</div>

<style>
  .scroll { flex: 1; min-height: 0; overflow: auto; background: var(--surface); }
  .empty { padding: 48px 16px; text-align: center; color: var(--text-3); font-size: 13px; }
  table { border-collapse: separate; border-spacing: 0; min-width: 100%; font-size: 12.5px; }
  th {
    position: sticky; top: 0; z-index: 1;
    padding: 9px 16px; text-align: left; white-space: nowrap;
    font-size: 12px; font-weight: 600; color: var(--text-2);
    background: color-mix(in srgb, var(--sunken) 55%, var(--surface)); border-bottom: 1px solid var(--border); border-right: 1px solid var(--border-soft);
  }
  td {
    padding: 8px 16px; max-width: 420px;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    border-bottom: 1px solid var(--border-soft); border-right: 1px solid var(--border-soft);
    font-size: 13px; font-variant-numeric: tabular-nums;
  }
  .r { text-align: right; }
  td.mono { font-size: 12px; color: var(--text-2); }
  td.ty-cell { color: var(--accent); }
  tbody tr { cursor: default; }
  tbody tr:hover td { background: var(--row-hover); }
  tr.sel td { background: var(--row-sel); }
  .n { width: 1%; padding: 0 12px; text-align: center; color: var(--text-3); font-size: 12px; }
  .nul { color: var(--text-3); font-style: italic; }
</style>
