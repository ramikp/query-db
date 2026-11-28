<script lang="ts">
  // Read-only toggle in the header: an icon button. Amber closed lock when locked; red open lock when a PROD connection
  // is unlocked; grey open lock otherwise. The tooltip says what a click does.
  import { keys } from '../../lib/platform';
  import { ws } from '../../lib/workspace.svelte';
  import Icon from '../icons/Icon.svelte';

  const readOnly = $derived(ws.readOnly);
  const prod = $derived(ws.prod);
</script>

<button class="lock" class:ro={readOnly} class:hot={!readOnly && prod} role="switch" aria-checked={readOnly} aria-label="Read-only" disabled={ws.locking} onclick={ws.toggleLock}
  data-tip={keys(`${readOnly ? 'Read-only. Click to allow changes' : prod ? 'Editable on PROD. Click to make read-only' : 'Editable. Click to make read-only'}  ⇧⌘L`)} data-tip-pos="start">
  <Icon name={ws.locking ? 'loader' : readOnly ? 'lockSolid' : 'unlock'} size={16} class={ws.locking ? 'spin' : ''} />
</button>

<style>
  .lock {
    --c: var(--text-2);
    flex: none; display: grid; place-items: center; width: 28px; height: 28px;
    border: 0; border-radius: 999px; background: none; color: var(--c); cursor: pointer; transition: background 0.15s, color 0.15s;
  }
  .lock:hover:not(:disabled) { background: var(--surface); color: var(--text); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08); }
  .lock.ro { --c: #d97706; }
  .lock.hot { --c: var(--danger); }
  .lock.ro, .lock.hot { background: color-mix(in srgb, var(--c) 13%, transparent); }
  .lock.ro:hover:not(:disabled), .lock.hot:hover:not(:disabled) { background: color-mix(in srgb, var(--c) 20%, transparent); color: var(--c); }
  .lock:disabled { cursor: progress; opacity: 0.6; }
  @media (prefers-reduced-motion: reduce) { .lock { transition: none; } }
</style>
