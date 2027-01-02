<script lang="ts">
  import { ChevronLeft, ChevronRight } from '@lucide/svelte';
  import { onMount } from 'svelte';
  import { AnnotationMode, GlobalWorkerOptions, getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
  import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
  import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

  const resources = import.meta.glob<string>([
    '../../../node_modules/pdfjs-dist/cmaps/*.bcmap',
    '../../../node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}',
  ], { eager: true, import: 'default', query: '?url&no-inline' });
  const resourceUrls = new Map(Object.entries(resources).map(([path, url]) => [path.split('/').at(-1), url]));

  class LocalPdfResources {
    async fetch({ kind, filename }: { kind: string; filename: string }) {
      const url = resourceUrls.get(filename);
      if (!['cMapUrl', 'standardFontDataUrl'].includes(kind) || !url) {
        throw new Error('PDF resource unavailable.');
      }
      const request = await fetch(url);
      if (!request.ok) throw new Error('Could not load the bundled PDF resource.');
      return new Uint8Array(await request.arrayBuffer());
    }
  }

  let { data, name }: { data: string; name: string } = $props();
  GlobalWorkerOptions.workerSrc = workerUrl;

  let pdf = $state.raw<PDFDocumentProxy>();
  let pageNumber = $state(1);
  let renderedPage = $state(0);
  let canvas = $state<HTMLCanvasElement>();
  let error = $state('');
  let raw = $state<string>();

  function bytes() {
    return Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
  }

  function showRaw() {
    raw = new TextDecoder().decode(bytes()).replaceAll('\0', '␀');
  }

  onMount(() => {
    let mounted = true;
    const task = getDocument({
      data: bytes(), enableXfa: false, useWasm: false, disableFontFace: true,
      useSystemFonts: true, useWorkerFetch: false, BinaryDataFactory: LocalPdfResources, maxImageSize: 24_000_000, isOffscreenCanvasSupported: false,
    });
    void task.promise.then((document) => {
      if (mounted) pdf = document;
    }, () => {
      if (mounted) {
        error = 'The PDF preview could not be opened.';
        showRaw();
      }
    });
    return () => {
      mounted = false;
      void task.destroy().catch(() => undefined);
    };
  });

  $effect(() => {
    if (!pdf || !canvas || raw !== undefined) return;
    const page = pageNumber;
    const surface = canvas;
    let cancelled = false;
    let rendering: RenderTask | undefined;
    renderedPage = 0;
    error = '';
    void pdf.getPage(page).then(async (documentPage) => {
      if (cancelled) return;
      const original = documentPage.getViewport({ scale: 1 });
      const viewport = documentPage.getViewport({ scale: Math.min(1.75, 2400 / Math.max(original.width, original.height)) });
      surface.width = Math.max(1, Math.ceil(viewport.width));
      surface.height = Math.max(1, Math.ceil(viewport.height));
      rendering = documentPage.render({ canvas: surface, viewport, annotationMode: AnnotationMode.DISABLE });
      await rendering.promise;
      if (!cancelled) renderedPage = page;
    }).catch(() => {
      if (!cancelled) error = 'This PDF page could not be displayed.';
    });
    return () => {
      cancelled = true;
      rendering?.cancel();
    };
  });
</script>

<section class="pdf" aria-label={'PDF preview for ' + name}>
  {#if pdf && raw === undefined}
    <div class="page-controls" role="group" aria-label="PDF page navigation">
      <button type="button" aria-label="Previous page" title="Previous page" disabled={pageNumber <= 1}
        onclick={() => pageNumber--}><ChevronLeft size={16} /></button>
      <span aria-live="polite">Page {pageNumber} of {pdf.numPages}</span>
      <button type="button" aria-label="Next page" title="Next page" disabled={pageNumber >= pdf.numPages}
        onclick={() => pageNumber++}><ChevronRight size={16} /></button>
    </div>
  {/if}
  <div class="page">
    {#if error}<p role="status">{error}</p>{/if}
    {#if raw !== undefined}
      <p>Raw file text · Read-only</p>
      <pre>{raw}</pre>
    {:else}
      {#if error}<button type="button" onclick={showRaw}>Show raw file text</button>{/if}
      {#if !error && !renderedPage}<p role="status">Rendering PDF…</p>{/if}
      <canvas bind:this={canvas} hidden={!renderedPage} aria-label={'PDF page ' + renderedPage}></canvas>
    {/if}
  </div>
</section>

<style>
  .pdf { display: flex; flex: 1; flex-direction: column; min-width: 0; min-height: 0; }
  .page-controls { display: flex; align-items: center; justify-content: center; gap: .45rem; padding: .35rem; border-bottom: 1px solid var(--border); }
  button { display: inline-flex; align-items: center; color: var(--text); background: var(--surface-panel); border: 1px solid var(--border); border-radius: var(--control-radius); padding: .25rem; font: inherit; }
  button:disabled { opacity: .4; }
  .page { flex: 1; min-height: 0; overflow: auto; padding: .75rem; }
  canvas:not([hidden]) { display: block; max-width: 100%; height: auto; margin: 0 auto; }
  pre { white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
