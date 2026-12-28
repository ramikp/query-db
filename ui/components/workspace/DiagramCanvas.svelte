<script lang="ts">
  // Draws a diagram (lib/diagram.ts lays it out): table boxes, a curve per foreign key column, zoom in the corner.
  // Hovering a table brings out its lines; clicking a table's name calls onopen. ⌘ + wheel or the buttons zoom.
  // Export saves the whole diagram as PNG (twice its size) or SVG, in the theme's colours.
  import { untrack } from 'svelte';
  import { save as saveDialog } from '@tauri-apps/plugin-dialog';
  import { offerReveal } from '../../lib/dialog';
  import { api, errMsg } from '../../lib/api';
  import { HEAD, ROW, W, svgToPng, toSvg, type Layout } from '../../lib/diagram';
  import { fileName } from '../../lib/kinds';
  import Icon from '../icons/Icon.svelte';

  let { shape, name, onopen, fit = false, hint = '' }: {
    shape: Layout;
    name: string; // the exported file's suggested name, without extension
    onopen: (table: string) => void;
    fit?: boolean; // start zoomed out to fit the pane
    hint?: string; // a line at the bottom (e.g. "No foreign keys")
  } = $props();

  let canvas = $state<HTMLDivElement>();
  let zoom = $state(1);
  const MIN = 0.15, MAX = 2;
  const setZoom = (z: number) => (zoom = Math.min(MAX, Math.max(MIN, Math.round(z * 100) / 100)));
  const fitZoom = () => canvas && setZoom(Math.min(1, (canvas.clientWidth - 16) / shape.w, (canvas.clientHeight - 16) / shape.h));
  $effect(() => {
    shape;
    if (fit) untrack(fitZoom);
  });

  let hot = $state<string | null>(null); // the hovered table
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches; // no travelling dots, just one at rest
  const near = $derived(hot ? new Set(shape.links.flatMap((l) => (l.from === hot || l.to === hot ? [l.from, l.to] : [])).concat(hot)) : null);

  let exporting = $state(false);
  let note = $state(''); // the last export's outcome, shown for a moment
  let noteTimer: ReturnType<typeof setTimeout>;
  const say = (s: string) => {
    note = s;
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => (note = ''), 4000);
  };

  async function exportImage() {
    const path = await saveDialog({
      title: 'Export diagram',
      defaultPath: `${name.replace(/[^\w.-]+/g, '_')}.png`,
      filters: [{ name: 'PNG image', extensions: ['png'] }, { name: 'SVG image', extensions: ['svg'] }],
    });
    if (!path || !canvas) return; // cancelled
    exporting = true;
    try {
      const css = getComputedStyle(canvas), v = (n: string) => css.getPropertyValue(n).trim();
      const svg = toSvg(shape, {
        bg: v('--sunken'), surface: v('--surface'), head: v('--sunken'), mainHead: v('--accent-soft'), border: v('--border'),
        soft: v('--border-soft'), text: v('--text'), muted: v('--text-3'), accent: v('--accent'), line: v('--text-3'), pk: '#c27803',
      });
      if (/\.svg$/i.test(path)) await api.saveText(path, svg);
      else await api.saveBytes(/\.png$/i.test(path) ? path : `${path}.png`, await svgToPng(svg, shape.w, shape.h));
      say(`Exported to ${fileName(path)}`);
      void offerReveal(path);
    } catch (e) {
      say(`Export failed: ${errMsg(e)}`);
    } finally {
      exporting = false;
    }
  }

  function onwheel(ev: WheelEvent) {
    if (!ev.metaKey && !ev.ctrlKey) return; // pinch-zoom on a trackpad comes as ctrl + wheel
    ev.preventDefault();
    setZoom(zoom * (ev.deltaY < 0 ? 1.1 : 1 / 1.1));
  }
</script>

<div class="canvas" bind:this={canvas} {onwheel}>
  <div class="stage" style:width="{shape.w}px" style:height="{shape.h}px" style:zoom>
    <svg width={shape.w} height={shape.h} aria-hidden="true">
      {#each shape.links as l, i (i)}
        {@const on = !!hot && (l.from === hot || l.to === hot)}
        <g class:on class:out={on && l.from === hot} class:inn={on && l.from !== hot} class:dim={!!hot && !on}>
          <path d={l.d} />
          {#if on}
            {#each still ? [0] : [0, 0.93, 1.87] as lag (lag)}
              <!-- a dot rides the link from the foreign key to the table it points at; with reduced motion it rests in the middle -->
              <circle class="dot" r="4.5"><animateMotion dur="2.8s" begin="-{lag}s" repeatCount="indefinite" path={l.d} keyPoints={still ? '0.5;0.5' : '0;1'} keyTimes="0;1" calcMode="linear" /></circle>
            {/each}
          {/if}
          <circle class="many" cx={l.a[0]} cy={l.a[1]} r="3.5" />
          <circle class="one" cx={l.b[0]} cy={l.b[1]} r="3.5" />
        </g>
      {/each}
    </svg>
    {#each shape.boxes as b (b.name + b.x)}
      <section class="box" class:main={b.main} class:dim={!!near && !near.has(b.name)} style:left="{b.x}px" style:top="{b.y}px" style:width="{W}px"
        style:--head="{HEAD}px" style:--row="{ROW}px" onpointerenter={() => (hot = b.name)} onpointerleave={() => hot === b.name && (hot = null)} aria-label={b.name}>
        {#if b.main}
          <header><Icon name="table" size={13} stroke={2.2} /><span class="ellipsis">{b.name}</span></header>
        {:else}
          <button class="head" title="Open {b.name}" onclick={() => onopen(b.name)}>
            <Icon name="table" size={13} stroke={2.2} /><span class="ellipsis">{b.name}</span>
          </button>
        {/if}
        {#each b.cols as c (c.name)}
          <div class="col" title="{c.name} {c.type}{c.pk ? ' · primary key' : ''}{c.fk ? ' · foreign key' : ''}">
            <span class="mark" class:pk={c.pk} class:fk={c.fk && !c.pk}>{c.pk ? 'PK' : c.fk ? 'FK' : ''}</span>
            <span class="ellipsis name">{c.name}</span>
            <span class="ellipsis type mono">{c.type}</span>
          </div>
        {:else}
          <div class="col none">Columns not available</div>
        {/each}
      </section>
    {/each}
  </div>
</div>
<div class="zoom" role="group" aria-label="Export and zoom">
  <button class="export" onclick={exportImage} disabled={exporting} title="Export as PNG or SVG"><Icon name="download" size={13} stroke={2.2} />{exporting ? 'Exporting…' : 'Export'}</button>
  <button onclick={() => setZoom(zoom / 1.2)} aria-label="Zoom out" disabled={zoom <= MIN}>−</button>
  <button class="pct" onclick={() => (zoom = 1)} aria-label="Actual size" title="Actual size">{Math.round(zoom * 100)}%</button>
  <button onclick={() => setZoom(zoom * 1.2)} aria-label="Zoom in" disabled={zoom >= MAX}><Icon name="plus" size={12} stroke={2.4} /></button>
  <button class="fit" onclick={fitZoom} aria-label="Fit to the pane" title="Fit">Fit</button>
</div>
{#if note}<p class="hint note" role="status">{note}</p>{:else if hint}<p class="hint">{hint}</p>{/if}

<style>
  /* dotted paper */
  .canvas {
    flex: 1; min-width: 0; overflow: auto; display: flex; /* the stage's auto margins centre it, and it still scrolls when larger */
    background: radial-gradient(circle, var(--border) 1px, transparent 1.2px) 0 0 / 18px 18px, var(--sunken);
  }
  .stage { position: relative; flex: none; margin: auto; }
  svg { position: absolute; inset: 0; overflow: visible; pointer-events: none; }
  path { fill: none; stroke: var(--text-3); stroke-width: 1.5; }
  circle.many { fill: var(--accent); }
  circle.one { fill: var(--surface); stroke: var(--text-3); stroke-width: 1.5; }
  g { transition: opacity 0.12s; }
  /* the hovered table's links: dashes travel from the foreign key to the table it points at. Purple: its own foreign keys (out); green: tables pointing at it (in) */
  g.out { --flow: var(--kw); }
  g.inn { --flow: var(--ok); }
  g.on path { stroke: var(--flow, var(--accent)); stroke-width: 2; }
  g.on circle.one { stroke: var(--flow, var(--accent)); }
  g.on circle.many { fill: var(--flow, var(--accent)); }
  circle.dot { fill: var(--flow, var(--accent)); stroke: var(--surface); stroke-width: 1.5; }
  g.dim { opacity: 0.15; }
  .box { transition: opacity 0.12s; }
  .box.dim { opacity: 0.35; }

  .box {
    position: absolute; overflow: hidden; border: 1px solid var(--border); border-radius: 10px; background: var(--surface);
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05), 0 6px 18px -10px rgba(0, 0, 0, 0.25); font-size: 12px;
  }
  .box.main { border-color: var(--accent); box-shadow: 0 0 0 3px var(--focus); }
  header, .head {
    display: flex; align-items: center; gap: 7px; width: 100%; height: var(--head); padding: 0 12px; box-sizing: border-box;
    border: 0; border-bottom: 1px solid var(--border-soft); background: color-mix(in srgb, var(--sunken) 60%, var(--surface));
    color: var(--text); font: inherit; font-weight: 650; text-align: left;
  }
  .main header { background: var(--accent-soft); color: var(--accent-text); }
  .head { cursor: pointer; }
  .head:hover { color: var(--accent); }
  .col { display: flex; align-items: center; gap: 8px; height: var(--row); padding: 0 12px; box-sizing: border-box; }
  .col + .col { border-top: 1px solid var(--border-soft); }
  .col.none { color: var(--text-3); font-style: italic; }
  .mark { flex: none; width: 18px; font-size: 9.5px; font-weight: 700; letter-spacing: 0.02em; color: var(--text-3); }
  .mark.pk { color: #c27803; }
  .mark.fk { color: var(--accent); }
  .name { flex: 1; min-width: 0; }
  .type { flex: none; max-width: 45%; font-size: 11px; color: var(--text-3); }

  .zoom {
    position: absolute; right: 14px; bottom: 14px; display: flex; overflow: hidden;
    border: 1px solid var(--border); border-radius: 999px; background: var(--surface); box-shadow: 0 2px 8px -4px rgba(0, 0, 0, 0.3);
  }
  .zoom button { display: grid; place-items: center; min-width: 30px; height: 28px; padding: 0 8px; border: 0; background: none; color: var(--text); font: inherit; font-size: 13px; cursor: pointer; }
  .zoom button:hover:not(:disabled) { background: var(--hover); }
  .zoom button:disabled { opacity: 0.4; cursor: default; }
  .zoom .export { display: flex; align-items: center; white-space: nowrap; gap: 6px; padding: 0 12px; border-right: 1px solid var(--border-soft); font-size: 12px; }
  .hint.note { padding: 5px 12px; border-radius: 999px; background: var(--surface); box-shadow: 0 2px 8px -4px rgba(0, 0, 0, 0.3); color: var(--text-2); }
  .zoom .fit { border-left: 1px solid var(--border-soft); font-size: 11.5px; color: var(--text-2); }
  .zoom .pct { min-width: 48px; font-size: 11.5px; color: var(--text-2); font-variant-numeric: tabular-nums; }
  .hint { position: absolute; left: 50%; bottom: 18px; margin: 0; transform: translateX(-50%); font-size: 12px; color: var(--text-3); }
</style>
