<script lang="ts">
  import { invoke } from '@tauri-apps/api/core';
  import { getCurrentWindow } from '@tauri-apps/api/window';
  import { onMount } from 'svelte';

  type Entry = { name: string; directory: boolean };
  type Listing = { project: string; entries: Entry[]; partial: boolean };

  let listing = $state<Listing | null>(null);
  type FolderState = { expanded: boolean; entries?: Entry[]; partial?: boolean; error?: string };
  let folders = $state<Record<string, FolderState>>({});
  let projectRevision = 0;
  let busy = $state(false);
  let error = $state('');

  type OpenFile = { path: string; initialText: string; savedText: string; text: string };
  let MonacoEditor = $state.raw<typeof import('./MonacoEditor.svelte').default>();
  let file = $state<OpenFile | null>(null);
  let dirty = $derived(file !== null && file.text !== file.savedText);

  function canDiscard() {
    return dirty ? invoke<boolean>('confirm_discard') : Promise.resolve(true);
  }

  onMount(() => {
    const closeListener = getCurrentWindow().onCloseRequested(async (event) => {
      if (busy) {
        event.preventDefault();
        return;
      }
      busy = true;
      try {
        if (!(await canDiscard())) event.preventDefault();
      } catch (reason) {
        event.preventDefault();
        error = String(reason);
      } finally {
        busy = false;
      }
    });
    void closeListener.catch((reason) => { error = String(reason); });
    return () => { void closeListener.then((unlisten) => unlisten(), () => undefined); };
  });

  async function openFile(path: string) {
    if (busy || file?.path === path) return;
    busy = true;
    error = '';
    try {
      if (!(await canDiscard())) return;
      const [text, Editor] = await Promise.all([
        invoke<string>('read_file', { path }),
        MonacoEditor ?? import('./MonacoEditor.svelte').then((module) => module.default),
      ]);
      MonacoEditor = Editor;
      file = { path, initialText: text, savedText: text, text };
    } catch (reason) {
      error = String(reason);
    } finally {
      busy = false;
    }
  }

  async function saveFile() {
    if (busy || !file || !dirty) return;
    busy = true;
    error = '';
    const current = file;
    const text = current.text;
    try {
      await invoke('save_file', { path: current.path, original: current.savedText, text });
      current.savedText = text;
    } catch (reason) {
      error = String(reason);
    } finally {
      busy = false;
    }
  }

  async function openProject() {
    busy = true;
    error = '';
    try {
      if (!(await canDiscard())) return;
      const result = await invoke<Listing | null>('open_project');
      if (result) {
        listing = result;
        file = null;
        folders = {};
        projectRevision++;
      }
    } catch (reason) {
      error = String(reason);
    } finally {
      busy = false;
    }
  }

  async function toggleFolder(path: string) {
    const folder = folders['/' + path];
    if (folder) {
      folder.expanded = !folder.expanded;
      if (!folder.expanded || !folder.error) return;
    }

    const revision = projectRevision;
    folders['/' + path] = { expanded: true };
    try {
      const result = await invoke<Listing>('list_project_folder', { directory: path });
      if (revision === projectRevision) {
        Object.assign(folders['/' + path], { entries: result.entries, partial: result.partial });
      }
    } catch (reason) {
      if (revision === projectRevision) folders['/' + path].error = String(reason);
    }
  }
</script>

{#snippet entries(items: Entry[], parent: string)}
  <ul>
    {#each items as entry (entry.name)}
      {@const path = parent ? parent + '/' + entry.name : entry.name}
      {@const folder = folders['/' + path]}
      <li>
        {#if entry.directory}
          <button class="entry" disabled={busy} aria-expanded={folder?.expanded ?? false}
            onclick={() => toggleFolder(path)}>
            <span aria-hidden="true">{folder?.expanded ? '▾' : '▸'}</span>{entry.name}
          </button>
          {#if folder?.expanded}
            <div class="children">
              {#if folder.error}
                <p class="error" role="alert">{folder.error}</p>
              {:else if folder.entries}
                {#if folder.entries.length}
                  {@render entries(folder.entries, path)}
                {:else}
                  <p>No visible files or folders.</p>
                {/if}
                {#if folder.partial}<p role="status">This folder exceeds the listing limit.</p>{/if}
              {:else}
                <p role="status">Loading…</p>
              {/if}
            </div>
          {/if}
        {:else}
          <button class="entry" disabled={busy} aria-current={file?.path === path ? 'true' : undefined}
            onclick={() => openFile(path)}><span aria-hidden="true">·</span>{entry.name}</button>
        {/if}
      </li>
    {/each}
  </ul>
{/snippet}

<header>
  <h1>Agentrance IDE</h1>
  <button class="open" disabled={busy} onclick={openProject}>Open Folder…</button>
</header>

<main>
  <aside aria-labelledby="explorer" aria-busy={busy}>
    <h2 id="explorer">Explorer</h2>
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    {#if listing}
      <p class="project" title={listing.project}>{listing.project.split(/[\\/]/).filter(Boolean).at(-1) ?? listing.project}</p>
      {#if listing.entries.length}
        {@render entries(listing.entries, '')}
      {:else}
        <p>No visible files or folders.</p>
      {/if}
      {#if listing.partial}<p role="status">This folder exceeds the listing limit.</p>{/if}
    {:else}
      <p>Open a local folder to browse its files.</p>
    {/if}
  </aside>
  <section class="workspace" aria-label="Editor">
    {#if file && MonacoEditor}
      <div class="file-bar">
        <span title={file.path}>{file.path}{dirty ? ' • Unsaved' : ''}</span>
        <button class="open" disabled={busy || !dirty} onclick={saveFile}>Save</button>
      </div>
      {#key file.path}
        <MonacoEditor path={file.path} initialText={file.initialText} readOnly={busy}
          onChange={(text) => { if (file) file.text = text; }} onSave={saveFile} />
      {/key}
    {:else}
      <p class="empty">Select a file in Explorer to edit it.</p>
    {/if}
  </section>
</main>

<style>
  :global(body) {
    margin: 0;
    font: 14px system-ui, sans-serif;
    color: #e2e9f4;
    background: #131924;
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    padding: .8rem 1rem;
    border-bottom: 1px solid #344053;
    background: #192231;
  }
  h1, h2 { margin: 0; font-size: 1rem; }
  button { font: inherit; color: inherit; cursor: pointer; }
  button:disabled { opacity: .65; cursor: default; }
  button:focus-visible { outline: 2px solid #67dbca; outline-offset: 1px; }
  .open { padding: .45rem .75rem; background: #28685f; border: 0; border-radius: .35rem; }
  :global(#app) { height: 100dvh; display: flex; flex-direction: column; }
  main { flex: 1; min-height: 0; display: flex; }
  aside {
    flex: 0 0 clamp(12rem, 26%, 22rem);
    box-sizing: border-box;
    overflow: auto;
    padding: .9rem;
    background: #192231;
    border-right: 1px solid #344053;
  }
  .project { margin: .8rem 0 .25rem; font-weight: 600; overflow-wrap: anywhere; }
  .entry { border: 0; background: transparent; overflow-wrap: anywhere; }
  ul { list-style: none; padding: 0; margin: 0; }
  .children { margin-left: .65rem; padding-left: .55rem; border-left: 1px solid #344053; }
  .children p { margin: .25rem 0; }
  .entry {
    display: flex;
    gap: .45rem;
    align-items: baseline;
    padding: .35rem .25rem;
    width: 100%;
    text-align: left;
    box-sizing: border-box;
  }
  button.entry:hover:not(:disabled) { background: #263449; border-radius: .25rem; }
  .entry span { color: #72d9c9; }
  .entry[aria-current] { background: #2b3c4e; border-radius: .25rem; }
  .workspace { display: flex; flex: 1; flex-direction: column; min-width: 0; }
  .file-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: .65rem;
    padding: .45rem .75rem;
    border-bottom: 1px solid #344053;
  }
  .file-bar span { overflow-wrap: anywhere; }
  .empty { margin: auto; }
  p { color: #aebcd0; }
  .error { color: #ffb9aa; }
</style>
