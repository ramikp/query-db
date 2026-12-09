<script lang="ts">
  // Shown in the work area when no tab is open.
  import { keys } from '../../lib/platform';
  import { ws } from '../../lib/workspace.svelte';
  import EmptyTables from '../icons/EmptyTables.svelte';
</script>

<div class="empty">
  <div class="art"><EmptyTables /></div>
  <h2>Connected to {ws.conn.name}</h2>
  <p>Pick a {ws.noun} on the left to browse it, or start a query with <kbd>{keys('⌘T')}</kbd>.</p>
  <div class="actions">
    <button class="btn" onclick={() => ws.findTick++}>Find a {ws.noun} <kbd>{keys('⌘K')}</kbd></button>
  </div>
</div>

<style>
  .empty { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; padding: 24px; text-align: center; }
  .art { margin-bottom: 14px; }
  h2 { margin: 0; font-size: 17px; font-weight: 650; letter-spacing: -0.02em; }
  p { margin: 0; font-size: 13.5px; color: var(--text-2); }
  .actions { display: flex; gap: 8px; margin-top: 14px; }
  .btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 7px; height: 34px; padding: 0 13px;
    border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--text); font: inherit; font-size: 13px; cursor: pointer;
  }
  .btn:hover { border-color: var(--text-3); }
  kbd { padding: 2px 6px; border: 1px solid var(--border); border-radius: 999px; background: var(--sunken); font: 500 11px -apple-system, system-ui, sans-serif; color: var(--text-3); }
</style>
