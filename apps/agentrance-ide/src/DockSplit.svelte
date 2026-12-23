<script lang="ts">
  import { onMount } from 'svelte';
  import type { Snippet } from 'svelte';

  type Axis = 'horizontal' | 'vertical';

  let {
    axis,
    label,
    ratio = $bindable(0.5),
    firstMin = 180,
    secondMin = 280,
    firstVisible = true,
    secondVisible = true,
    first,
    second,
    onResizeEnd,
    collapseOnNarrow = true,
  }: {
    axis: Axis;
    label: string;
    ratio?: number;
    firstMin?: number;
    secondMin?: number;
    firstVisible?: boolean;
    secondVisible?: boolean;
    first: Snippet;
    second: Snippet;
    onResizeEnd: () => void;
    collapseOnNarrow?: boolean;
  } = $props();

  const splitterSize = 8;
  let host: HTMLDivElement;
  let bounds = $state({ width: 0, height: 0 });
  let availableSize = $derived(axis === 'horizontal' ? bounds.width : bounds.height);
  let drag = $state<{
    pointerId: number;
    pointerOffset: number;
  } | null>(null);

  let usableRatio = $derived.by(() => {
    if (availableSize <= splitterSize) return ratio;
    const available = availableSize - splitterSize;
    const { minRatio, maxRatio } = dragBounds(available);
    return Math.min(maxRatio, Math.max(minRatio, ratio));
  });

  let effectiveMinimums = $derived.by(() => {
    const available = Math.max(1, availableSize - splitterSize);
    const scale = Math.min(1, available * 0.7 / (firstMin + secondMin));
    return {
      first: Math.floor(firstMin * scale),
      second: Math.floor(secondMin * scale),
    };
  });

  let template = $derived.by(() => {
    if (!firstVisible || !secondVisible) {
      return axis === 'horizontal' ? 'minmax(0, 1fr)' : 'minmax(0, 1fr)';
    }
    const firstTrack = `minmax(${effectiveMinimums.first}px, ${usableRatio}fr)`;
    const secondTrack = `minmax(${effectiveMinimums.second}px, ${1 - usableRatio}fr)`;
    return `${firstTrack} ${splitterSize}px ${secondTrack}`;
  });

  onMount(() => {
    const observer = new ResizeObserver(() => {
      const { width, height } = host.getBoundingClientRect();
      bounds = { width, height };
    });
    observer.observe(host);
    return () => observer.disconnect();
  });

  function dragBounds(available: number) {
    const scale = Math.min(1, available * 0.7 / (firstMin + secondMin));
    const minRatio = firstMin * scale / available;
    const maxRatio = 1 - secondMin * scale / available;
    return { minRatio, maxRatio };
  }

  function coordinate(event: PointerEvent | KeyboardEvent) {
    return axis === 'horizontal'
      ? 'clientX' in event ? event.clientX : 0
      : 'clientY' in event ? event.clientY : 0;
  }

  function startDrag(event: PointerEvent) {
    if (!firstVisible || !secondVisible || event.button !== 0) return;
    event.preventDefault();
    const splitterBounds = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const splitterCenter = axis === 'horizontal'
      ? splitterBounds.left + splitterBounds.width / 2
      : splitterBounds.top + splitterBounds.height / 2;
    drag = {
      pointerId: event.pointerId,
      pointerOffset: coordinate(event) - splitterCenter,
    };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }

  function moveDrag(event: PointerEvent) {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const bounds = host.getBoundingClientRect();
    const origin = axis === 'horizontal' ? bounds.left : bounds.top;
    const size = axis === 'horizontal' ? bounds.width : bounds.height;
    const available = Math.max(1, size - splitterSize);
    const separatorCenter = coordinate(event) - drag.pointerOffset;
    const next = (separatorCenter - origin - splitterSize / 2) / available;
    const { minRatio, maxRatio } = dragBounds(available);
    ratio = Math.min(maxRatio, Math.max(minRatio, next));
  }

  function finishDrag(event: PointerEvent) {
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag = null;
    onResizeEnd();
  }

  function resizeByKeyboard(event: KeyboardEvent) {
    const backward = axis === 'horizontal' ? 'ArrowLeft' : 'ArrowUp';
    const forward = axis === 'horizontal' ? 'ArrowRight' : 'ArrowDown';
    const available = Math.max(1, availableSize - splitterSize);
    const { minRatio, maxRatio } = dragBounds(available);
    let next = usableRatio;
    if (event.key === backward) next -= event.shiftKey ? 0.1 : 0.02;
    else if (event.key === forward) next += event.shiftKey ? 0.1 : 0.02;
    else if (event.key === 'Home') next = minRatio;
    else if (event.key === 'End') next = maxRatio;
    else return;
    event.preventDefault();
    ratio = Math.min(maxRatio, Math.max(minRatio, next));
    onResizeEnd();
  }
</script>

<div class="split" class:collapse-narrow={collapseOnNarrow} class:horizontal={axis === 'horizontal'} class:vertical={axis === 'vertical'}
  class:first-hidden={!firstVisible} class:second-hidden={!secondVisible}
  style:grid-template-columns={axis === 'horizontal' ? template : undefined}
  style:grid-template-rows={axis === 'vertical' ? template : undefined}
  bind:this={host}>
  <div class="pane first" hidden={!firstVisible}>{@render first()}</div>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions (ARIA separators are keyboard-operable splitters.) -->
  <div class="splitter" class:dragging={drag !== null}
    role="separator" aria-label={label}
    aria-orientation={axis === 'horizontal' ? 'vertical' : 'horizontal'}
    aria-valuemin={Math.round(dragBounds(Math.max(1, availableSize - splitterSize)).minRatio * 100)}
    aria-valuemax={Math.round(dragBounds(Math.max(1, availableSize - splitterSize)).maxRatio * 100)}
    aria-valuenow={Math.round(usableRatio * 100)} aria-valuetext={Math.round(usableRatio * 100) + '%'}
    tabindex={firstVisible && secondVisible ? 0 : -1}
    hidden={!firstVisible || !secondVisible}
    onpointerdown={startDrag} onpointermove={moveDrag} onpointerup={finishDrag}
    onpointercancel={finishDrag} onlostpointercapture={finishDrag}
    onkeydown={resizeByKeyboard}></div>
  <div class="pane second" hidden={!secondVisible}>{@render second()}</div>
</div>

<style>
  .split { display: grid; flex: 1; min-width: 0; min-height: 0; overflow: hidden; }
  .horizontal { grid-template-rows: minmax(0, 1fr); }
  .vertical { grid-template-columns: minmax(0, 1fr); }
  .pane {
    position: relative;
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }
  .pane[hidden], .splitter[hidden] { display: none; }
  .horizontal > .first { grid-column: 1; grid-row: 1; }
  .horizontal > .splitter { grid-column: 2; grid-row: 1; }
  .horizontal > .second { grid-column: 3; grid-row: 1; }
  .vertical > .first { grid-column: 1; grid-row: 1; }
  .vertical > .splitter { grid-column: 1; grid-row: 2; }
  .vertical > .second { grid-column: 1; grid-row: 3; }
  .horizontal.first-hidden > .splitter, .horizontal.second-hidden > .splitter { display: none; }
  .horizontal.first-hidden > .second, .horizontal.second-hidden > .first { grid-column: 1; }
  .vertical.first-hidden > .splitter, .vertical.second-hidden > .splitter { display: none; }
  .vertical.first-hidden > .second, .vertical.second-hidden > .first { grid-row: 1; }
  .splitter {
    position: relative;
    z-index: 1;
    touch-action: none;
    outline-offset: -2px;
  }
  .horizontal > .splitter { cursor: col-resize; }
  .vertical > .splitter { cursor: row-resize; }
  .splitter::after { position: absolute; content: ''; background: var(--border); }
  .horizontal > .splitter::after { inset: 0 auto; left: 3px; width: 1px; }
  .vertical > .splitter::after { inset: auto 0; top: 3px; height: 1px; }
  .splitter:hover::after, .splitter:focus-visible::after, .splitter.dragging::after {
    background: var(--accent);
  }
  .splitter:focus-visible { outline: 2px solid var(--accent); }
  @media (max-width: 700px) {
    .horizontal.collapse-narrow { grid-template-columns: minmax(0, 1fr) !important; }
    .horizontal.collapse-narrow > .splitter { display: none; }
    .horizontal.collapse-narrow > .first, .horizontal.collapse-narrow > .second { grid-column: 1; grid-row: 1; }
  }
</style>
