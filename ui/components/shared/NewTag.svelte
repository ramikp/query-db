<script lang="ts">
  import { addTag } from '../../lib/tags.svelte';

  let { oncreate, big = false }: { oncreate?: (tag: string) => void; big?: boolean } = $props(); // big: pill sized like filter chips
  let editing = $state(false);
  let value = $state('');

  function commit() {
    const t = addTag(value);
    value = '';
    editing = false;
    if (t) oncreate?.(t);
  }
</script>

{#if editing}
  <!-- svelte-ignore a11y_autofocus -->
  <input
    class:big
    bind:value
    autofocus
    maxlength="20"
    placeholder="Tag name"
    aria-label="New tag name"
    onkeydown={(e) => {
      if (e.key === 'Enter') { e.preventDefault(); commit(); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); value = ''; editing = false; }
    }}
    onblur={commit}
  />
{:else}
  <button type="button" class:big onclick={() => (editing = true)}>+ New tag</button>
{/if}

<style>
  button, input {
    height: 20px; padding: 0 7px; border-radius: 999px; font: inherit; font-size: 10.5px; font-weight: 600; letter-spacing: 0.04em;
  }
  button { border: 1px dashed var(--border); background: none; color: var(--text-3); cursor: pointer; }
  button:hover { color: var(--text); border-color: var(--text-3); }
  input { width: 100px; border: 1px solid var(--accent); outline: none; background: var(--surface); color: var(--text); text-transform: uppercase; }
  .big { height: 28px; padding: 0 12px; border-radius: 999px; font-size: 12.5px; font-weight: 500; letter-spacing: 0; }
  input.big { width: 130px; }
</style>
