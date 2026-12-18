<script lang="ts">
  let { params }: { params: unknown } = $props();

  function record(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown> : {};
  }

  function text(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim() ? value : undefined;
  }

  function formatted(value: unknown): string {
    return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  }

  const kinds: Record<string, string> = {
    read: 'Read', edit: 'Edit', delete: 'Delete', move: 'Move', search: 'Search',
    execute: 'Execute', think: 'Think', fetch: 'Fetch', switch_mode: 'Switch mode',
  };
  let tool = $derived(record(record(params).toolCall));
  let kind = $derived(text(tool.kind));
  let locations = $derived(Array.isArray(tool.locations) ? tool.locations.map(record) : []);
  let content = $derived(Array.isArray(tool.content) ? tool.content.map(record) : []);
</script>

<div class="permission-details">
  {#if kind}<p>Action: {Object.hasOwn(kinds, kind) ? kinds[kind] : kind}</p>{/if}
  <p>{text(tool.title) ?? 'The provider did not describe this action.'}</p>
  {#each locations as location}
    {#if text(location.path)}
      <p>File: <code>{text(location.path)}</code>{typeof location.line === 'number' ? ' · Line ' + location.line : ''}</p>
    {/if}
  {/each}
  {#if tool.rawInput != null}
    <strong>Tool input</strong>
    <pre>{formatted(tool.rawInput)}</pre>
  {/if}
  {#each content as item}
    {#if item.type === 'diff'}
      <p>Proposed change: <code>{text(item.path) ?? 'Path not supplied'}</code></p>
      <strong>Before</strong>
      <pre>{typeof item.oldText === 'string' ? item.oldText : 'Not supplied'}</pre>
      <strong>After</strong>
      <pre>{typeof item.newText === 'string' ? item.newText : 'Not supplied'}</pre>
    {:else if item.type === 'content'}
      {@const block = record(item.content)}
      {#if block.type === 'text' && typeof block.text === 'string'}<pre>{block.text}</pre>{/if}
    {/if}
  {/each}
  <details>
    <summary>Technical details</summary>
    <pre>{formatted(params)}</pre>
  </details>
</div>

<style>
  .permission-details { overflow-wrap: anywhere; }
  p { margin: .25rem 0; white-space: pre-wrap; }
  pre {
    margin: .2rem 0 .45rem;
    padding: .35rem;
    overflow: auto;
    max-height: 8rem;
    white-space: pre-wrap;
    background: var(--surface-panel);
  }
  details { margin: .3rem 0; }
  summary { cursor: pointer; }
</style>
