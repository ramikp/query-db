<script lang="ts">
  // <Icon name="close" size={14} stroke={2.4} />. All icons are in icons.ts. Decorative: give the button an aria-label.
  import { ICONS, type IconName } from './icons';

  let { name, size = 14, stroke = 1.9, class: cls }: { name: IconName; size?: number; stroke?: number; class?: string } = $props();
</script>

<svg class={cls} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={stroke} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{@html ICONS[name]}</svg>
