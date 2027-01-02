<script lang="ts">
  import { tick } from 'svelte';
  import { invoke } from '@tauri-apps/api/core';
  import { micromark } from 'micromark';
  import { gfm, gfmHtml } from 'micromark-extension-gfm';

  let { text, onLink, linkPolicy = 'web', copyCode = false }: {
    text: string;
    onLink: (href: string) => void;
    linkPolicy?: 'web' | 'project';
    copyCode?: boolean;
  } = $props();
  // Escape raw HTML and keep image downloads out of untrusted transcripts.
  const extensions = [gfm(), { disable: { null: ['labelStartImage'] } }];
  let html = $derived(micromark(text, { extensions, htmlExtensions: [gfmHtml()] }));

  let container = $state<HTMLDivElement>();
  $effect(() => {
    const rendered = html;
    const root = container;
    if (!copyCode || !root) return;
    void tick().then(() => {
      if (html !== rendered || container !== root) return;
      for (const code of Array.from(root.querySelectorAll('pre > code'))) {
        if (code.parentElement?.querySelector('[data-code-copy]')) continue;
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.codeCopy = '';
        button.textContent = 'Copy code';
        code.before(button);
      }
    });
  });

  async function copyBlock(button: HTMLButtonElement) {
    const text = button.parentElement?.querySelector('code')?.textContent;
    if (text == null) return;
    try {
      await invoke('copy_text', { text });
      button.textContent = 'Copied';
    } catch {
      button.textContent = 'Copy failed';
    }
  }

  function follow(event: MouseEvent) {
    const copyButton = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('button[data-code-copy]') : null;
    if (copyButton) {
      void copyBlock(copyButton);
      return;
    }
    const anchor = event.target instanceof Element ? event.target.closest('a') : null;
    if (!anchor) return;
    event.preventDefault();
    const href = anchor.getAttribute('href');
    if (href && (linkPolicy === 'project' || /^https?:\/\//i.test(href))) onLink(href);
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<div class="markdown" bind:this={container} role="document" onclick={follow} onauxclick={(event) => {
  if (event.target instanceof Element && event.target.closest('a')) event.preventDefault();
}}>
  {@html html}
</div>

<style>
  .markdown { overflow-wrap: anywhere; }
  .markdown :global(> :first-child) { margin-top: 0; }
  .markdown :global(> :last-child) { margin-bottom: 0; }
  .markdown :global(pre) { padding: .55rem; overflow-x: auto; background: var(--surface-panel); }
  .markdown :global([data-code-copy]) {
    position: sticky; inset-inline-start: 0; display: block;
    margin: 0 0 .4rem auto; padding: .15rem .4rem;
    color: var(--text); background: var(--surface-editor); border: 1px solid var(--border);
    border-radius: var(--control-radius); font: inherit; cursor: pointer;
  }
  .markdown :global(a) { color: var(--accent); }
  .markdown :global(blockquote) { margin-inline: .5rem 0; padding-inline-start: .5rem; border-left: 2px solid var(--border); }
  .markdown :global(table) { display: block; overflow-x: auto; }
</style>
