<script lang="ts">
  import { openModal } from '../../lib/dialog';
  import Icon from '../icons/Icon.svelte';
  // Shared modal for the table/column/index/row dialogs: native <dialog> (Esc, focus trap, backdrop), a title row,
  // the caller's fields, the statement that will run, errors, and Cancel + the main button.
  // `run` does the work: it throws to show an error and keep the dialog open; on success the dialog closes.
  import type { Snippet } from 'svelte';
  import { errMsg } from '../../lib/api';

  let { title, label, icon, children, sql, submit, alt, disabled = false, danger = false, quiet = false, loading = false, width = 460, run, onclose }: {
    title?: Snippet; // none: just the × in the corner (name the dialog with `label`)
    label?: string;
    icon?: Snippet; // shown before the title (the drop dialog's warning)
    children: Snippet; // the fields
    sql?: string; // preview of what will run
    submit?: string; // main button label; without it (and run) the dialog only shows information: no footer
    alt?: { label: string; onclick: () => void; disabled?: boolean; tip?: string }; // a second button beside the main one (Cancel moves left)
    disabled?: boolean;
    danger?: boolean; // red main button
    quiet?: boolean; // a plain confirmation: no ×, grey text, borderless buttons, the main one only tinted
    loading?: boolean; // the caller is fetching something (e.g. columns): shows the progress line
    width?: number;
    run?: () => Promise<void>;
    onclose: () => void;
  } = $props();

  const id = $props.id();
  let dialog = $state<HTMLDialogElement>();
  let busy = $state(false);
  let error = $state('');

  $effect(() => {
    openModal(dialog);
  });

  async function onsubmit(ev: SubmitEvent) {
    ev.preventDefault();
    if (!run) return void dialog?.close();
    if (disabled || busy) return;
    busy = true;
    error = '';
    try {
      await run();
      dialog?.close();
    } catch (e) {
      error = errMsg(e);
    } finally {
      busy = false;
    }
  }
</script>

<dialog class:quiet bind:this={dialog} {onclose} onclick={(ev) => ev.target === dialog && dialog?.close()} aria-labelledby={title ? `${id}-title` : undefined} aria-label={title ? undefined : label} style:width="min({width}px, calc(100vw - 48px))">
  <form {onsubmit} autocomplete="off">
    <div class="progress" class:on={busy || loading} role="progressbar" aria-label="Working" aria-hidden={!(busy || loading)}></div>
    <header class:bare={!title}>
      {#if icon}<div class="icon" class:danger aria-hidden="true">{@render icon()}</div>{/if}
      {#if title}<h2 id="{id}-title">{@render title()}</h2>{/if}
      {#if !quiet}<!-- Cancel, Esc and a click outside close it -->
      <button type="button" class="x" onclick={() => dialog?.close()} aria-label="Close">
        <Icon name="close" stroke={2.2} />
      </button>
      {/if}
    </header>

    <div class="body">
      {@render children()}
      {#if sql}<pre class="sql mono sel-text" aria-label="Statement that will run">{sql}</pre>{/if}
      {#if error}<p class="error sel-text" role="alert">{error}</p>{/if}
    </div>

    {#if run}
      <footer>
        <button type="button" class="btn" class:apart={!!alt} onclick={() => dialog?.close()}>Cancel</button>
        {#if alt}<button type="button" class="btn" disabled={alt.disabled || busy} data-tip={alt.tip} onclick={alt.onclick}>{alt.label}</button>{/if}
        <button type="submit" class="btn" class:primary={!danger} class:danger disabled={disabled || busy}>{#if busy}<Icon name="loader" size={14} stroke={2.4} class="spin" />{/if}{busy ? 'Working…' : submit}</button>
      </footer>
    {:else}
      <div class="pad" aria-hidden="true"></div>
    {/if}
  </form>
</dialog>

<style>
  dialog {
    max-height: calc(100vh - 48px); padding: 0; overflow: hidden; /* clips the progress line to the corners */
    border: 1px solid var(--border); border-radius: 22px; background: var(--surface); color: var(--text);
    box-shadow: 0 30px 80px -20px rgba(0, 0, 0, 0.45); animation: pop 0.16s ease-out;
  }
  dialog::backdrop { background: rgba(10, 12, 20, 0.35); backdrop-filter: blur(2px); }
  form { position: relative; display: flex; flex-direction: column; max-height: calc(100vh - 50px); }

  header { display: flex; align-items: center; gap: 12px; padding: 18px 18px 6px 20px; }
  header.bare { position: absolute; top: 10px; right: 10px; z-index: 1; padding: 0; }
  .bare + .body { padding-top: 22px; }
  .icon { flex: none; display: grid; place-items: center; width: 36px; height: 36px; border-radius: 11px; color: var(--accent); background: var(--accent-soft); }
  .icon.danger { color: var(--danger); background: color-mix(in srgb, var(--danger) 12%, transparent); }
  h2 { flex: 1; min-width: 0; margin: 0; font-size: 17px; font-weight: 650; letter-spacing: -0.02em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  h2 :global(.mono) { font-size: 15px; font-weight: 500; color: var(--text-2); }
  .x { flex: none; display: grid; place-items: center; width: 30px; height: 30px; border: 0; border-radius: 999px; background: none; color: var(--text-3); cursor: pointer; }
  .x:hover { background: var(--hover); color: var(--text); }

  .body { display: flex; flex-direction: column; gap: 12px; padding: 12px 20px 4px; overflow-y: auto; }
  /* Shared field styles for the dialogs' own markup */
  .body :global(.field) { display: flex; flex-direction: column; gap: 6px; font-size: 12.5px; color: var(--text-2); }
  .body :global(input:not([type='checkbox'])) {
    height: 36px; min-width: 0; padding: 0 11px; border: 1px solid var(--border); border-radius: 999px;
    background: var(--surface); color: var(--text); font-size: 13px; outline: none;
  }
  .body :global(input:not([type='checkbox']):focus) { border-color: var(--accent); box-shadow: 0 0 0 3px var(--focus); }
  .body :global(input[type='checkbox']) { width: 15px; height: 15px; margin: 0; accent-color: var(--accent); }
  .body :global(.check) { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--text); cursor: pointer; }
  .body :global(.muted) { margin: 0; font-size: 12px; color: var(--text-3); }
  .body :global(p) { margin: 0; }
  .sql { flex: none; margin: 0; padding: 10px 12px; max-height: 160px; overflow: auto; border: 1px solid var(--border-soft); border-radius: 12px; background: var(--sunken); font-size: 12px; color: var(--text-2); white-space: pre-wrap; word-break: break-all; }
  .error { padding: 9px 11px; border-radius: 12px; font-size: 12.5px; color: var(--danger); background: color-mix(in srgb, var(--danger) 10%, transparent); white-space: pre-wrap; }

  .pad { height: 18px; }
  footer { display: flex; justify-content: flex-end; gap: 8px; padding: 16px 20px 18px; }
  .btn { display: inline-flex; align-items: center; justify-content: center; gap: 7px; height: 34px; padding: 0 14px; border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--text); font: inherit; font-size: 13px; cursor: pointer; }
  .btn:hover:not(:disabled) { border-color: var(--text-3); }
  .btn.primary { border-color: var(--accent); background: var(--accent); color: var(--on-accent); font-weight: 500; }
  .btn.primary:hover:not(:disabled) { background: var(--accent-hover); }
  .btn.danger { border-color: var(--danger); background: var(--danger); color: var(--on-accent); font-weight: 500; }
  .btn.danger:hover:not(:disabled) { filter: brightness(1.08); }
  .btn:disabled { opacity: 0.55; cursor: default; }
  .btn.apart { margin-right: auto; }

  .quiet header { padding-top: 16px; }
  .quiet .body { padding-top: 4px; color: var(--text-3); font-size: 13.5px; line-height: 1.55; }
  .quiet .btn { border-color: transparent; background: var(--hover); padding: 0 18px; }
  .quiet .btn:hover:not(:disabled) { filter: brightness(0.96); }
  .quiet .btn.danger { background: color-mix(in srgb, var(--danger) 13%, transparent); color: var(--danger); }

  @keyframes pop { from { opacity: 0; transform: translateY(6px) scale(0.98); } }
  @media (prefers-reduced-motion: reduce) { dialog { animation: none; } }
</style>
