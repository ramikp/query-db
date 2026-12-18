<script lang="ts">
  import { kindColor, kindOf } from '../../lib/kinds';

  let { kind }: { kind: string } = $props();
  const k = $derived(kindOf(kind));
  const color = $derived(kindColor(k));
  // Dark brand marks (SQLite, MariaDB, PlanetScale) would vanish on a dark background: draw them in the text colour there.
  const inky = $derived(!!k.logo && luminance(k.logo.hex) < 0.2);
  // Very pale marks (DuckDB, ClickHouse, Turso) would vanish on a light background: darken them there.
  const pale = $derived(!!k.logo && luminance(k.logo.hex) > 0.75);

  function luminance(hex: string) {
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
</script>

<!-- Tints are mixed against the theme, so they read well in light and dark. -->
<div class="badge mono" class:logo={!!k.logo || !!k.img} class:inky class:pale aria-hidden="true" style:--t={color}>
  {#if k.img}
    <img src={k.img} alt="" />
  {:else if k.logo}
    <svg viewBox="0 0 24 24"><path d={k.logo.path} /></svg>
  {:else}
    {k.abbr}
  {/if}
</div>

<style>
  div {
    background: color-mix(in srgb, var(--t) var(--tint-mix), transparent);
    color: color-mix(in srgb, var(--t) 75%, var(--tint-text));
  }
  .logo { background: color-mix(in srgb, var(--t) 10%, var(--surface)); }
  img { width: 100%; height: 100%; object-fit: contain; }
  svg { width: 70%; height: 70%; fill: var(--t); }
  :global([data-theme='light']) .pale svg { fill: color-mix(in srgb, var(--t) 55%, black); }
  :global([data-theme='dark']) .logo { background: color-mix(in srgb, var(--t) 28%, var(--surface)); }
  :global([data-theme='dark']) svg { fill: color-mix(in srgb, var(--t) 35%, white); }
  :global([data-theme='dark']) .inky { background: var(--hover); }
  :global([data-theme='dark']) .inky svg { fill: var(--text); }
</style>
