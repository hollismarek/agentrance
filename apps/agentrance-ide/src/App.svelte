<script lang="ts">
  import { invoke } from '@tauri-apps/api/core';
  import { getCurrentWindow } from '@tauri-apps/api/window';
  import { onMount } from 'svelte';
  import { FolderClosed, FolderOpen, Save, Terminal as TerminalIcon } from '@lucide/svelte';

  import { fileIcon } from './fileIcon';
  import { appearanceKey, readAppearance, resolveTheme, type Appearance } from './theme';

  const systemAppearance = window.matchMedia('(prefers-color-scheme: dark)');
  let appearance = $state(readAppearance());
  let prefersDark = $state(systemAppearance.matches);
  let theme = $derived(resolveTheme(appearance, prefersDark));

  $effect.pre(() => {
    document.documentElement.dataset.theme = theme;
  });

  onMount(() => {
    const update = () => { prefersDark = systemAppearance.matches; };
    systemAppearance.addEventListener('change', update);
    update();
    return () => systemAppearance.removeEventListener('change', update);
  });

  function setAppearance(value: Appearance) {
    appearance = value;
    try {
      localStorage.setItem(appearanceKey, value);
    } catch {
      // Keep the choice for this window if persistence is unavailable.
    }
  }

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

  const mac = navigator.platform.startsWith('Mac');
  const modifier = mac ? 'Cmd' : 'Ctrl';
  const commands = [
    {
      id: 'project.open', label: 'Open Folder…', key: 'o', icon: FolderOpen,
      enabled: () => !busy, run: openProject,
    },
    {
      id: 'file.save', label: 'Save', key: 's', icon: Save,
      enabled: () => !busy && dirty, run: saveFile,
    },
  ];
  let fileMenuOpen = $state(false);
  let fileMenuButton: HTMLElement;
  let toolsMenuOpen = $state(false);
  let toolsMenuButton: HTMLElement;
  let settingsDialog: HTMLDialogElement;

  function openSettings() {
    toolsMenuOpen = false;
    settingsDialog.showModal();
  }

  function runCommand(command: (typeof commands)[number]) {
    if (!command.enabled()) return;
    if (fileMenuOpen) {
      fileMenuOpen = false;
      fileMenuButton.focus();
    }
    void command.run();
  }

  function handleShortcut(event: KeyboardEvent) {
    if (settingsDialog?.open) return;
    if (event.key === 'Escape' && (fileMenuOpen || toolsMenuOpen)) {
      event.preventDefault();
      const summary = toolsMenuOpen ? toolsMenuButton : fileMenuButton;
      fileMenuOpen = false;
      toolsMenuOpen = false;
      summary.focus();
      return;
    }
    const primaryModifier = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    if (!primaryModifier || event.isComposing || event.altKey || event.shiftKey) return;
    if (event.target instanceof Element && event.target.closest('.terminal-screen')) return;
    const command = commands.find(({ key }) => key === event.key.toLowerCase());
    if (!command) return;
    event.preventDefault();
    if (!event.repeat) runCommand(command);
  }

  let TerminalPanel = $state.raw<typeof import('./TerminalPanel.svelte').default>();
  let terminalVisible = $state(false);
  let loadingTerminal = $state(false);

  async function toggleTerminal() {
    if (loadingTerminal) return;
    if (terminalVisible || TerminalPanel) {
      terminalVisible = !terminalVisible;
      return;
    }
    loadingTerminal = true;
    try {
      TerminalPanel = (await import('./TerminalPanel.svelte')).default;
      terminalVisible = true;
    } catch (reason) {
      error = String(reason);
    } finally {
      loadingTerminal = false;
    }
  }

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
            <span class="entry-icon" aria-hidden="true">
              {#if folder?.expanded}<FolderOpen size={16} />{:else}<FolderClosed size={16} />{/if}
            </span>{entry.name}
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
          {@const Icon = fileIcon(entry.name)}
          <button class="entry" disabled={busy} aria-current={file?.path === path ? 'true' : undefined}
            onclick={() => openFile(path)}>
            <span class="entry-icon" aria-hidden="true"><Icon size={16} /></span>{entry.name}
          </button>
        {/if}
      </li>
    {/each}
  </ul>
{/snippet}

<svelte:window onkeydowncapture={handleShortcut} />

<header>
  <nav class="menu-bar" aria-label="Application menu">
    <details name="application-menu" bind:open={fileMenuOpen} onfocusout={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) fileMenuOpen = false;
    }}>
      <summary bind:this={fileMenuButton}>File</summary>
      <div class="menu-items">
        {#each commands as command (command.id)}
          <button disabled={!command.enabled()} onclick={() => runCommand(command)}>
            {command.label}<kbd>{modifier}+{command.key.toUpperCase()}</kbd>
          </button>
        {/each}
      </div>
    </details>
    <details name="application-menu" bind:open={toolsMenuOpen} onfocusout={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) toolsMenuOpen = false;
    }}>
      <summary bind:this={toolsMenuButton}>Tools</summary>
      <div class="menu-items">
        <button onclick={openSettings}>Settings…</button>
      </div>
    </details>
  </nav>
  <div class="toolbar" role="group" aria-label="Workspace commands">
    {#each commands as command (command.id)}
      {@const Icon = command.icon}
      <button class="icon-button" disabled={!command.enabled()} aria-label={command.label}
        title={command.label + ' (' + modifier + '+' + command.key.toUpperCase() + ')'}
        onclick={() => runCommand(command)}>
        <Icon size={16} aria-hidden="true" />
      </button>
    {/each}
    <button class="icon-button" aria-label="Terminal" aria-pressed={terminalVisible}
      title="Toggle Terminal" disabled={!listing || loadingTerminal} onclick={toggleTerminal}>
      <TerminalIcon size={16} aria-hidden="true" />
    </button>
  </div>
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
    <div class="editor-area">
      {#if file && MonacoEditor}
        <div class="file-bar">
          <span title={file.path}>{file.path}{dirty ? ' • Unsaved' : ''}</span>
        </div>
        {#key file.path}
          <MonacoEditor path={file.path} initialText={file.initialText} readOnly={busy} {theme}
            onChange={(text) => { if (file) file.text = text; }} />
        {/key}
      {:else}
        <p class="empty">Select a file in Explorer to edit it.</p>
      {/if}
    </div>
    {#if TerminalPanel}
      <TerminalPanel project={listing?.project ?? null} visible={terminalVisible} {theme} />
    {/if}
  </section>
</main>

<dialog bind:this={settingsDialog} aria-labelledby="settings-title" onclose={() => toolsMenuButton.focus()}>
  <h2 id="settings-title">Settings</h2>
  <div class="setting-row">
    <label for="appearance">Appearance</label>
    <select id="appearance" value={appearance} onchange={(event) =>
      setAppearance(event.currentTarget.value as Appearance)}>
      <option value="system">System</option>
      <option value="light">Light</option>
      <option value="dark">Dark</option>
    </select>
  </div>
  <form method="dialog">
    <button class="settings-done">Done</button>
  </form>
</dialog>

<style>
  header {
    border-bottom: 1px solid var(--border);
    background: var(--surface-chrome);
  }
  h2 { margin: 0; font-size: 1rem; }
  .menu-bar, .toolbar { display: flex; align-items: center; gap: var(--control-gap); }
  .menu-bar { min-height: var(--menu-height); padding-inline: 4px; border-bottom: 1px solid var(--border); }
  .toolbar { min-height: var(--toolbar-height); padding-inline: 4px; }
  dialog {
    box-sizing: border-box;
    width: min(25rem, calc(100% - 2rem));
    padding: 1rem;
    color: var(--text);
    background: var(--surface-panel);
    border: 1px solid var(--border);
    border-radius: var(--control-radius);
  }
  dialog::backdrop { background: rgb(0 0 0 / 45%); }
  .setting-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    padding-block: 1rem;
  }
  .setting-row select { padding: .25rem .4rem; }
  dialog form { display: flex; justify-content: flex-end; }
  .settings-done {
    background: var(--button-surface);
    padding: .3rem .7rem;
    border: 1px solid var(--border);
    border-radius: var(--control-radius);
  }
  details { position: relative; }
  summary { list-style: none; cursor: pointer; padding: .2rem .55rem; }
  summary::-webkit-details-marker { display: none; }
  .menu-items {
    position: absolute;
    z-index: 10;
    top: 100%;
    left: 0;
    min-width: 12rem;
    padding: 4px;
    background: var(--surface-panel);
    border: 1px solid var(--border);
    border-radius: var(--control-radius);
  }
  .menu-items button {
    display: flex;
    justify-content: space-between;
    gap: .75rem;
    width: 100%;
    padding: .35rem .5rem;
    border: 0;
    background: transparent;
    text-align: left;
  }
  kbd, label { color: var(--text-secondary); }
  kbd { font: inherit; white-space: nowrap; }
  select { font: inherit; color: inherit; background: var(--surface-panel); border: 1px solid var(--border); border-radius: var(--control-radius); }
  button { font: inherit; color: inherit; cursor: pointer; }
  button:disabled { opacity: .65; cursor: default; }
  button:focus-visible, select:focus-visible, summary:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .icon-button {
    display: grid;
    place-items: center;
    width: var(--toolbar-control-size);
    height: var(--toolbar-control-size);
    border: 0;
    border-radius: var(--control-radius);
    background: transparent;
  }
  summary:hover, details[open] summary, .icon-button:hover:not(:disabled),
  .menu-items button:hover:not(:disabled) { background: var(--hover); }
  .icon-button:active:not(:disabled) { background: var(--button-pressed); }
  main { flex: 1; min-height: 0; display: flex; }
  aside {
    flex: 0 0 clamp(12rem, 26%, 22rem);
    box-sizing: border-box;
    overflow: auto;
    padding: .9rem;
    background: var(--surface-panel);
    border-right: 1px solid var(--border);
  }
  .project { margin: .8rem 0 .25rem; font-weight: 600; overflow-wrap: anywhere; }
  .entry { border: 0; background: transparent; overflow-wrap: anywhere; }
  ul { list-style: none; padding: 0; margin: 0; }
  .children { margin-left: .65rem; padding-left: .55rem; border-left: 1px solid var(--border); }
  .children p { margin: .25rem 0; }
  .entry {
    display: flex;
    gap: var(--control-gap);
    align-items: center;
    min-height: var(--tree-row-height);
    padding: 1px var(--control-gap);
    width: 100%;
    text-align: left;
    box-sizing: border-box;
  }
  button.entry:hover:not(:disabled) { background: var(--hover); border-radius: .25rem; }
  .entry-icon { display: flex; flex: none; color: var(--text-secondary); }
  .entry[aria-expanded="true"] .entry-icon { color: var(--accent); }
  .entry[aria-current] { background: var(--selection); border-radius: .25rem; }
  .icon-button[aria-pressed="true"] { background: var(--selection); }
  .editor-area { display: flex; flex: 1; flex-direction: column; min-height: 0; }
  .workspace { display: flex; flex: 1; flex-direction: column; min-width: 0; }
  .file-bar {
    display: flex;
    align-items: center;
    min-height: 26px;
    padding-inline: .5rem;
    border-bottom: 1px solid var(--border);
  }
  .file-bar span { overflow-wrap: anywhere; }
  .empty { margin: auto; }
  p { color: var(--text-secondary); }
  .error { color: var(--error); }
</style>
