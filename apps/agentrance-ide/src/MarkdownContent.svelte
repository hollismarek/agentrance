<script lang="ts">
  import { micromark } from 'micromark';
  import { gfm, gfmHtml } from 'micromark-extension-gfm';

  let { text, onLink, linkPolicy = 'web' }: {
    text: string;
    onLink: (href: string) => void;
    linkPolicy?: 'web' | 'project';
  } = $props();
  // Escape raw HTML and keep image downloads out of untrusted transcripts.
  const extensions = [gfm(), { disable: { null: ['labelStartImage'] } }];
  let html = $derived(micromark(text, { extensions, htmlExtensions: [gfmHtml()] }));

  function follow(event: MouseEvent) {
    const anchor = event.target instanceof Element ? event.target.closest('a') : null;
    if (!anchor) return;
    event.preventDefault();
    const href = anchor.getAttribute('href');
    if (href && (linkPolicy === 'project' || /^https?:\/\//i.test(href))) onLink(href);
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<div class="markdown" role="document" onclick={follow} onauxclick={(event) => {
  if (event.target instanceof Element && event.target.closest('a')) event.preventDefault();
}}>
  {@html html}
</div>

<style>
  .markdown { overflow-wrap: anywhere; }
  .markdown :global(> :first-child) { margin-top: 0; }
  .markdown :global(> :last-child) { margin-bottom: 0; }
  .markdown :global(pre) { padding: .55rem; overflow-x: auto; background: var(--surface-panel); }
  .markdown :global(a) { color: var(--accent); }
  .markdown :global(blockquote) { margin-inline: .5rem 0; padding-inline-start: .5rem; border-left: 2px solid var(--border); }
  .markdown :global(table) { display: block; overflow-x: auto; }
</style>
