<script lang="ts">
  import { openModal } from '../../lib/dialog';
  // Command-palette shell (Connections, Open database): a big search on top, the caller's rows, a hint bar below.
  // Native <dialog>: Esc or a click outside closes it. Rows use the classes styled here: .group, .row > button[role=option]
  // (.on when selected; --k tints it), .logo, .text (b + small), .state, .num, .x (hover action), .none.
  import type { Snippet } from 'svelte';
  import Icon from '../icons/Icon.svelte';
  import type { IconName } from '../icons/icons';

  let { label, placeholder, value = $bindable(''), icon = 'search', onkeydown, onclose, children, footer, list = $bindable() }: {
    label: string;
    placeholder: string;
    value?: string;
    icon?: IconName;
    onkeydown?: (ev: KeyboardEvent) => void;
    onclose: () => void;
    children: Snippet; // the rows
    footer: Snippet;
    list?: HTMLDivElement; // the scrolling list, for keeping the selection in view
  } = $props();

  let dialog = $state<HTMLDialogElement>();
  $effect(() => openModal(dialog));

  export const close = () => dialog?.close();
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_click_events_have_key_events -->
<dialog bind:this={dialog} {onclose} {onkeydown} onclick={(ev) => ev.target === dialog && dialog?.close()} aria-label={label}>
  <label class="search">
    <Icon name={icon} size={18} />
    <!-- svelte-ignore a11y_autofocus -->
    <input bind:value {placeholder} aria-label={placeholder} autofocus spellcheck="false" autocomplete="off" />
  </label>
  <div class="list" role="listbox" aria-label={label} bind:this={list}>{@render children()}</div>
  <footer>{@render footer()}</footer>
</dialog>

<style>
  dialog {
    width: min(560px, calc(100vw - 48px)); max-height: min(520px, calc(100vh - 96px)); margin: 12vh auto auto; padding: 0;
    flex-direction: column; overflow: hidden;
    border: 1px solid var(--border); border-radius: 18px; background: var(--surface); color: var(--text);
    box-shadow: 0 40px 90px -30px rgba(0, 0, 0, 0.5);
    animation: drop 0.16s cubic-bezier(0.2, 0.9, 0.3, 1.1);
  }
  dialog[open] { display: flex; }
  dialog::backdrop { background: rgba(10, 12, 20, 0.3); backdrop-filter: blur(3px); }
  @keyframes drop { from { opacity: 0; transform: translateY(-8px) scale(0.985); } }
  @media (prefers-reduced-motion: reduce) { dialog { animation: none; } }

  .search { flex: none; display: flex; align-items: center; gap: 12px; height: 56px; padding: 0 20px; border-bottom: 1px solid var(--border-soft); color: var(--text-3); }
  .search input { flex: 1; min-width: 0; height: 100%; border: 0; outline: none; background: none; color: var(--text); font: inherit; font-size: 16px; letter-spacing: -0.01em; }
  .search input::placeholder { color: var(--text-3); }

  .list { flex: 1; min-height: 0; overflow-y: auto; padding: 6px; }
  .list :global(.group) { padding: 10px 12px 4px; font-size: 12px; font-weight: 600; color: var(--text-3); }
  .list :global(.group:not(:first-child)) { margin-top: 6px; border-top: 1px solid var(--border-soft); padding-top: 14px; }
  .list :global(.row) { position: relative; }
  .list :global(.row > button[role='option']) {
    position: relative; display: flex; align-items: center; gap: 12px; width: 100%; height: 52px; padding: 0 14px 0 12px;
    border: 0; border-radius: 11px; background: none; color: var(--text); font: inherit; text-align: left; cursor: default;
  }
  /* The selected row: washed with --k (the database's brand colour), with an edge bar in it. */
  .list :global(.row > button.on) { background: color-mix(in srgb, var(--k, var(--accent)) 12%, var(--surface)); }
  .list :global(.row > button.on::before) { content: ''; position: absolute; left: 3px; top: 12px; bottom: 12px; width: 3px; border-radius: 3px; background: var(--k, var(--accent)); }
  .list :global(.row > button:focus-visible) { outline: 2px solid var(--accent); outline-offset: -2px; }
  .list :global(.logo) { position: relative; flex: none; display: flex; }
  .list :global(.logo .badge) { width: 32px; height: 32px; border-radius: 9px; font-size: 10px; }
  .list :global(.text) { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
  .list :global(.text b) { font-size: 14px; font-weight: 600; letter-spacing: -0.01em; }
  .list :global(.text small) { font-size: 12px; color: var(--text-3); }
  .list :global(.state) { flex: none; font-size: 12px; color: var(--text-3); }
  .list :global(.num) { flex: none; display: inline-grid; place-items: center; min-width: 20px; height: 20px; padding: 0 5px; border-radius: 5px; color: var(--text-3); font: 500 11px -apple-system, system-ui, sans-serif; }
  .list :global(.on .num) { background: var(--surface); color: var(--text-2); }
  .list :global(.row:has(.x) > button[role='option']) { padding-right: 46px; }
  .list :global(.x) {
    position: absolute; top: 14px; right: 12px; display: grid; place-items: center; width: 24px; height: 24px;
    border: 0; border-radius: 999px; background: none; color: var(--text-3); cursor: pointer; opacity: 0;
  }
  .list :global(.row:hover .x), .list :global(.x:focus-visible) { opacity: 1; }
  .list :global(.x:hover) { color: var(--danger); background: color-mix(in srgb, var(--danger) 12%, transparent); }
  .list :global(.none) { display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 48px 16px; font-size: 13.5px; color: var(--text-3); }
  .list :global(.none p) { margin: 0; }
  .list :global(.none button) { border: 0; background: none; color: var(--accent); font: inherit; cursor: pointer; }
  .list :global(.none button:hover) { text-decoration: underline; }

  footer { flex: none; display: flex; align-items: center; gap: 12px; min-height: 42px; padding: 0 12px 0 8px; border-top: 1px solid var(--border-soft); background: var(--sunken); font-size: 12px; color: var(--text-3); }
  footer :global(.new) { display: flex; align-items: center; gap: 6px; height: 28px; padding: 0 8px; border: 0; border-radius: 8px; background: none; color: var(--text-2); font: inherit; cursor: pointer; }
  footer :global(.new:hover:not(:disabled)) { background: var(--hover); color: var(--text); }
  footer :global(.new:disabled) { opacity: 0.45; cursor: default; }
  footer :global(.keys) { margin-left: auto; display: flex; align-items: center; gap: 4px; }
  footer :global(kbd) { display: inline-grid; place-items: center; min-width: 20px; height: 20px; padding: 0 5px; margin-left: 6px; border-radius: 5px; background: var(--hover); color: var(--text-2); font: 500 11px -apple-system, system-ui, sans-serif; }
  footer :global(.keys kbd:first-child), footer :global(.keys kbd + kbd) { margin-left: 0; }
  footer :global(.err) { margin: 0; padding: 8px 6px; color: var(--danger); overflow-wrap: anywhere; }
</style>
