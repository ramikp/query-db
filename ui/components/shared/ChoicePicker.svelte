<script lang="ts">
  // A dropdown of grouped choices that ends in "Custom…", which turns it into a text box for any other value.
  // A value that isn't one of the choices (typed earlier, copied from another table, or left over after the
  // choices changed) shows in the text box. The ▾ button goes back to the list.
  // Used for column types and column defaults.
  import Icon from '../icons/Icon.svelte';
  import type { ChoiceGroup } from '../../lib/sql';

  // no fallback on value: Svelte refuses bind:value={undefined} to a prop with one, and an unset default is normal
  let { groups, value = $bindable(), label, custom: customLabel, placeholder = '', fallback = '', compact = false, ghost = false, cell = false, disabled = false }: {
    ghost?: boolean; // no border until hover / focus, for fields laid out as a table
    cell?: boolean; // fills a spreadsheet cell: no border or radius, an outline inside it on focus
    disabled?: boolean;
    groups: ChoiceGroup[];
    value?: string; // unset reads as '' (e.g. "No default")
    label: string; // accessible name, e.g. "Column 2 type"
    custom: string; // the list's last entry, e.g. "Custom type…"
    placeholder?: string; // for the text box
    fallback?: string; // value when going back to the list from a value that isn't in it
    compact?: boolean; // the shorter height used in the column rows
  } = $props();

  const CUSTOM = '\u0000custom';
  const all = $derived(groups.flatMap((g) => g.options.map((o) => o.value)));
  // the list's own spelling, so a value written in another case still matches (integer / INTEGER)
  const match = $derived(all.find((v) => v.toLowerCase() === (value ?? '').trim().toLowerCase()));
  let typing = $state(false); // the user picked Custom
  const custom = $derived(typing || match === undefined);
  let focusNext = false; // focus the text box when the user picks Custom, not when it mounts as one

  function pick(v: string) {
    if (v === CUSTOM) {
      focusNext = true;
      typing = true;
    } else value = v;
  }

  function toList() {
    typing = false;
    if (match === undefined) value = fallback;
  }

  const focusIfAsked = (n: HTMLInputElement) => {
    if (focusNext) { n.focus(); n.select(); focusNext = false; }
  };
</script>

<span class="cp" class:compact class:ghost class:cell>
  {#if custom}
    <input class="mono" bind:value {placeholder} {disabled} aria-label="{label} (custom)" spellcheck="false" {@attach focusIfAsked} />
    <button type="button" class="back" onclick={toList} aria-label="Pick {label.toLowerCase()} from the list" data-tip="Pick from the list">
      <Icon name="chevron" size={13} stroke={2.2} />
    </button>
  {:else}
    <select class="mono" class:empty={!value} value={match} {disabled} onchange={(e) => pick(e.currentTarget.value)} aria-label={label}>
      {#each groups as g (g.label)}
        <optgroup label={g.label}>
          {#each g.options as o (o.value)}<option value={o.value}>{o.label}</option>{/each}
        </optgroup>
      {/each}
      <optgroup label="Other">
        <option value={CUSTOM}>{customLabel}</option>
      </optgroup>
    </select>
    <Icon name="chevron" size={13} stroke={2.2} class="caret" />
  {/if}
</span>

<style>
  .cp { position: relative; display: flex; min-width: 0; height: 36px; }
  .cp.compact { height: 32px; }
  /* .cp.cp: outranks the Modal's shared input rule (Svelte 5 scopes with :where, so one class only ties) */
  .cp.cp select, .cp.cp input {
    flex: 1; min-width: 0; height: 100%; padding: 0 30px 0 11px; border: 1px solid var(--border); border-radius: 999px;
    background: var(--surface); color: var(--text); font-size: 12.5px; outline: none;
  }
  .cp.cp select { appearance: none; cursor: pointer; text-overflow: ellipsis; }
  .cp.cp select:hover, .cp.cp input:hover { border-color: var(--text-3); }
  .cp.cp select:focus, .cp.cp input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--focus); }
  .cp.cp input { border-style: dashed; } /* reads as "typed by you", not a list choice */
  .cp.cp input:focus { border-style: solid; }
  .cp.ghost select, .cp.ghost input { border-color: transparent; border-radius: 9px; background: none; font-size: 13px; padding-left: 10px; }
  .cp.ghost select:hover, .cp.ghost input:hover { border-color: transparent; background: var(--hover); }
  .cp.ghost select:focus, .cp.ghost input:focus { border-color: var(--accent); background: var(--surface); }
  .cp.ghost input { border-color: var(--border); } /* a typed value keeps its dashed outline */
  .cp.ghost :global(.caret) { opacity: 0.6; }
  .cp.cell { height: 100%; }
  .cp.cell select, .cp.cell input { border: 0; border-radius: 0; background: none; padding: 0 28px 0 16px; font-size: 12.5px; }
  .cp.cell select:hover, .cp.cell input:hover { background: none; }
  .cp.cell select:focus, .cp.cell input:focus { box-shadow: inset 0 0 0 2px var(--accent); background: var(--surface); }
  .cp.cell input { box-shadow: inset 0 0 0 1px var(--border); border-radius: 0; } /* a typed value: a thin outline */
  .cp.cell :global(.caret) { right: 10px; opacity: 0.5; }
  .cp.cell .back { right: 2px; width: 22px; height: 22px; }
  .cp.cp select:disabled { cursor: default; opacity: 0.55; }
  .cp.cp.cell select.empty { font-family: "SF Mono", ui-monospace, Menlo, monospace; } /* reads like the grid's other muted placeholders */
  .cp.cp select.empty { color: var(--text-3); font-family: inherit; } /* "No default": a choice, but not a value */
  .cp select option { color: var(--text); }
  .cp :global(.caret) { position: absolute; right: 11px; top: 50%; translate: 0 -50%; color: var(--text-3); pointer-events: none; }
  .back {
    position: absolute; right: 4px; top: 50%; translate: 0 -50%; display: grid; place-items: center; width: 26px; height: 26px;
    border: 0; border-radius: 999px; background: none; color: var(--text-3); cursor: pointer;
  }
  .back:hover { background: var(--hover); color: var(--text); }
</style>
