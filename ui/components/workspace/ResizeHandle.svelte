<script lang="ts">
  // The drag handle in the gap beside a docked panel. side="left": the panel is the element before it; "right": the one after.
  // The panel keeps its stylesheet width until it's dragged; a double-click goes back to that. The width is remembered.
  let { side, key, label, min, max }: { side: 'left' | 'right'; key: string; label: string; min: number; max: number } = $props();

  // svelte-ignore state_referenced_locally
  let width = $state(Number(localStorage.getItem(key)) || 0); // 0: not dragged
  let el = $state<HTMLElement>();
  let shown = $state(0); // what's on screen, for aria-valuenow
  let drag: { x: number; w: number } | null = null;
  const grow = $derived(side === 'left' ? 1 : -1); // moving the pointer right widens a left panel, narrows a right one
  const panel = () => (side === 'left' ? el!.previousElementSibling : el!.nextElementSibling) as HTMLElement;

  $effect(() => {
    panel().style.flexBasis = width ? `${width}px` : '';
  });
  $effect(() => {
    const p = panel();
    const seen = new ResizeObserver(() => (shown = p.offsetWidth));
    seen.observe(p);
    return () => seen.disconnect();
  });

  const resize = (w: number) => (width = Math.round(Math.min(max, Math.max(min, w))));
  const save = () => (width ? localStorage.setItem(key, String(width)) : localStorage.removeItem(key));
  function start(e: PointerEvent) {
    if (e.button !== 0) return;
    e.preventDefault(); // no text selection while dragging
    el!.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, w: panel().offsetWidth };
  }
  function move(e: PointerEvent) {
    if (drag) resize(drag.w + grow * (e.clientX - drag.x));
  }
  function end() {
    if (drag) save();
    drag = null;
  }
  function reset() {
    width = 0;
    save();
  }
  function arrows(e: KeyboardEvent) {
    const step = e.key === 'ArrowLeft' ? -16 : e.key === 'ArrowRight' ? 16 : 0;
    if (!step) return;
    e.preventDefault();
    resize(panel().offsetWidth + grow * step);
    save();
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions (a focusable separator is a widget) -->
<div bind:this={el} class="resize" role="separator" aria-orientation="vertical" aria-label={label} tabindex="0"
  aria-valuemin={min} aria-valuemax={max} aria-valuenow={shown} title="Drag to resize, double-click to reset"
  onpointerdown={start} onpointermove={move} onlostpointercapture={end} ondblclick={reset} onkeydown={arrows}></div>

<style>
  /* Sits in the 8px gap between the panel and the sheet, and takes no room of its own. */
  .resize { flex: none; width: var(--gap); margin: 0 calc(-1 * var(--gap)); position: relative; cursor: col-resize; touch-action: none; }
  .resize::after {
    content: ''; position: absolute; top: 50%; left: 50%; width: 3px; height: 36px; transform: translate(-50%, -50%);
    border-radius: 999px; background: var(--accent); opacity: 0; transition: opacity 0.15s;
  }
  .resize:hover::after, .resize:active::after, .resize:focus-visible::after { opacity: 1; }
  .resize:focus-visible { outline: none; }
</style>
