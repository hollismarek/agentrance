<script lang="ts">
  import { onMount } from 'svelte';
  import { Maximize, ZoomIn, ZoomOut } from '@lucide/svelte';

  let { source, name, zoom = $bindable() }: { source: string; name: string; zoom?: number } = $props();
  let viewport: HTMLDivElement;
  let width = $state(0);
  let height = $state(0);
  let naturalWidth = $state(0);
  let naturalHeight = $state(0);
  let percentage = $derived(zoom ?? 100);
  let fitScale = $derived(
    width > 0 && height > 0 && naturalWidth > 0 && naturalHeight > 0
      ? Math.min(1, width / naturalWidth, height / naturalHeight)
      : 1,
  );

  onMount(() => {
    const observer = new ResizeObserver(([entry]) => {
      width = entry.contentRect.width;
      height = entry.contentRect.height;
    });
    observer.observe(viewport);
    return () => observer.disconnect();
  });
</script>

<section class="image-viewer" aria-label={'Image preview for ' + name}>
  <div class="zoom-bar" role="group" aria-label="Image zoom">
    <ZoomOut size={16} aria-hidden="true" />
    <input type="range" min="25" max="400" step="5" value={percentage}
      aria-label="Image zoom" aria-valuetext={percentage + '% of fit size'}
      oninput={(event) => { zoom = event.currentTarget.valueAsNumber; }} />
    <ZoomIn size={16} aria-hidden="true" />
    <span>{percentage}%</span>
    <button type="button" title="Fit image to viewer" aria-label="Fit image to viewer"
      onclick={() => { zoom = 100; }}><Maximize size={16} aria-hidden="true" /> Fit</button>
  </div>
  <div class="image-viewport" bind:this={viewport}>
    <img src={source} alt={name}
      style:width={naturalWidth ? (naturalWidth * fitScale * percentage / 100) + 'px' : undefined}
      style:height={naturalHeight ? (naturalHeight * fitScale * percentage / 100) + 'px' : undefined}
      onload={(event) => {
        if (!(event.currentTarget instanceof HTMLImageElement)) return;
        naturalWidth = event.currentTarget.naturalWidth;
        naturalHeight = event.currentTarget.naturalHeight;
      }} />
  </div>
</section>

<style>
  .image-viewer { display: flex; flex: 1; flex-direction: column; min-height: 0; min-width: 0; }
  .zoom-bar { display: flex; align-items: center; gap: .35rem; padding: .3rem .55rem; border-bottom: 1px solid var(--border); }
  .zoom-bar input { min-width: 2.5rem; width: 9rem; accent-color: var(--accent); }
  .zoom-bar span { min-width: 3rem; font-variant-numeric: tabular-nums; }
  .zoom-bar button { display: inline-flex; align-items: center; gap: .25rem; color: var(--text); background: var(--surface-panel); border: 1px solid var(--border); border-radius: var(--control-radius); padding: .2rem .35rem; font: inherit; }
  .image-viewport { display: flex; flex: 1; min-width: 0; min-height: 0; overflow: auto; padding: 1rem; }
  .image-viewport img { flex: none; display: block; margin: auto; }
</style>
