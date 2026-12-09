<script module lang="ts">
  /** Lets the current step paint before work that blocks the page (laying out the diagram). */
  export const painted = () => new Promise<void>((done) => requestAnimationFrame(() => setTimeout(done)));
</script>

<script lang="ts">
  // Covers a diagram or table while it loads, saying which step it's on.
  // `later`: only appears if the wait is noticeable, so paging through a quick table doesn't flash.
  import Icon from '../icons/Icon.svelte';

  let { step, later = false }: { step: string; later?: boolean } = $props();
</script>

<div class="loader" class:later role="status">
  <Icon name="loader" size={22} class="spin" />
  <span>{step}</span>
</div>

<style>
  .loader { position: absolute; inset: 0; z-index: 10; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; background: var(--surface); font-size: 13px; color: var(--text-2); font-variant-numeric: tabular-nums; }
  .later { animation: appear 0.1s 0.15s both; }
  @keyframes appear { from { opacity: 0; } }
</style>
