<script lang="ts">
  import { invoke } from '@tauri-apps/api/core';
  import { getCurrentWindow } from '@tauri-apps/api/window';
  import { onMount, tick } from 'svelte';
  import { Code, Eye, FolderClosed, FolderOpen, PanelLeft, Save, Terminal as TerminalIcon, MessagesSquare, X } from '@lucide/svelte';

  import { parseProviders, type Provider } from '@agentrance/providers';
  import DockSplit from './DockSplit.svelte';
  import ProviderSettings from './ProviderSettings.svelte';
  import { markdownHeadingSlug, resolveMarkdownLink } from './markdownLinks';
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

  const narrowLayout = window.matchMedia('(max-width: 700px)');
  let narrow = $state(narrowLayout.matches);
  onMount(() => {
    const update = () => {
      narrow = narrowLayout.matches;
      if (narrow) narrowExplorerVisible = false;
    };
    narrowLayout.addEventListener('change', update);
    update();
    return () => narrowLayout.removeEventListener('change', update);
  });

  function setAppearance(value: Appearance) {
    appearance = value;
  }

  type WorkspaceLayout = {
    version: 1;
    hiddenPanels: ('explorer' | 'terminal' | 'agent')[];
    tree: {
      type: 'split';
      id: 'root';
      axis: 'horizontal';
      ratio: number;
      first: { type: 'panel'; id: 'explorer' };
      second: {
        type: 'split';
        id: 'right';
        axis: 'horizontal';
        ratio: number;
        first: {
          type: 'split';
          id: 'center';
          axis: 'vertical';
          ratio: number;
          first: { type: 'panel'; id: 'editor' };
          second: { type: 'panel'; id: 'terminal' };
        };
        second: { type: 'panel'; id: 'agent' };
      };
    };
  };
  const workspaceLayoutKey = 'agentrance-ide.workspace-layout';

  function defaultWorkspaceLayout(): WorkspaceLayout {
    return {
      version: 1,
      hiddenPanels: ['terminal', 'agent'],
      tree: {
        type: 'split', id: 'root', axis: 'horizontal', ratio: 0.26,
        first: { type: 'panel', id: 'explorer' },
        second: {
          type: 'split', id: 'right', axis: 'horizontal', ratio: 0.57,
          first: {
            type: 'split', id: 'center', axis: 'vertical', ratio: 0.65,
            first: { type: 'panel', id: 'editor' },
            second: { type: 'panel', id: 'terminal' },
          },
          second: { type: 'panel', id: 'agent' },
        },
      },
    };
  }

  function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function readWorkspaceLayout(): WorkspaceLayout {
    const defaults = defaultWorkspaceLayout();
    try {
      const raw = localStorage.getItem(workspaceLayoutKey);
      if (!raw) return defaults;
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed) || parsed.version !== 1 || !isRecord(parsed.tree)) return defaults;
      const root = parsed.tree;
      const right = root.second;
      const center = isRecord(right) ? right.first : null;
      if (root.type !== 'split' || root.id !== 'root' || root.axis !== 'horizontal' ||
          !isRecord(root.first) || root.first.type !== 'panel' || root.first.id !== 'explorer' ||
          !isRecord(right) || right.type !== 'split' || right.id !== 'right' || right.axis !== 'horizontal' ||
          !isRecord(right.second) || right.second.type !== 'panel' || right.second.id !== 'agent' ||
          !isRecord(center) || center.type !== 'split' || center.id !== 'center' || center.axis !== 'vertical' ||
          !isRecord(center.first) || center.first.type !== 'panel' || center.first.id !== 'editor' ||
          !isRecord(center.second) || center.second.type !== 'panel' || center.second.id !== 'terminal') {
        return defaults;
      }
      const validRatio = (value: unknown, fallback: number) =>
        typeof value === 'number' && Number.isFinite(value) && value >= 0.1 && value <= 0.9 ? value : fallback;
      const allowedPanels = new Set(['explorer', 'terminal', 'agent']);
      const hiddenPanels = Array.isArray(parsed.hiddenPanels)
        ? [...new Set(parsed.hiddenPanels.filter((id): id is 'explorer' | 'terminal' | 'agent' =>
          typeof id === 'string' && allowedPanels.has(id)))]
        : defaults.hiddenPanels;
      return {
        version: 1,
        hiddenPanels,
        tree: {
          ...defaults.tree,
          ratio: validRatio(root.ratio, defaults.tree.ratio),
          second: {
            ...defaults.tree.second,
            ratio: validRatio(right.ratio, defaults.tree.second.ratio),
            first: {
              ...defaults.tree.second.first,
              ratio: validRatio(center.ratio, defaults.tree.second.first.ratio),
            },
          },
        },
      };
    } catch {
      return defaults;
    }
  }

  let workspaceLayout = $state(readWorkspaceLayout());

  type Entry = { name: string; directory: boolean };
  type Listing = { project: string; entries: Entry[]; partial: boolean };

  let listing = $state<Listing | null>(null);
  type FolderState = { expanded: boolean; entries?: Entry[]; partial?: boolean; error?: string };
  let folders = $state<Record<string, FolderState>>({});
  let projectRevision = 0;
  let busy = $state(false);
  let error = $state('');

  type OpenFile = { path: string; initialText: string; savedText: string; text: string; preview?: boolean; previewScroll?: number };
  let MonacoEditor = $state.raw<typeof import('./MonacoEditor.svelte').default>();
  let MarkdownPreview = $state.raw<typeof import('./MarkdownContent.svelte').default>();
  let loadingPreview = $state(false);
  let previewElement = $state<HTMLElement>();
  let openFiles = $state<OpenFile[]>([]);
  let file = $derived(openFiles.find((entry) => entry.path === activePath) ?? null);
  let activePath = $state('');
  let dirty = $derived(file !== null && file.text !== file.savedText);
  let isMarkdown = $derived(file !== null && /\.(md|markdown)$/i.test(file.path));
  let narrowExplorerVisible = $state(false);
  let explorerVisible = $derived(narrow
    ? narrowExplorerVisible
    : !workspaceLayout.hiddenPanels.includes('explorer'));
  let agentVisible = $derived(!workspaceLayout.hiddenPanels.includes('agent'));
  let terminalVisible = $derived(!workspaceLayout.hiddenPanels.includes('terminal'));
  let closingPaths = $state(new Set<string>());

  async function toggleMarkdownPreview() {
    if (!file || !isMarkdown || loadingPreview) return;
    const target = file;
    if (target.preview || MarkdownPreview) {
      target.preview = !target.preview;
      return;
    }
    loadingPreview = true;
    try {
      MarkdownPreview = (await import('./MarkdownContent.svelte')).default;
      if (openFiles.includes(target)) target.preview = true;
    } catch (reason) {
      error = String(reason);
    } finally {
      loadingPreview = false;
    }
  }

  function restorePreviewScroll(element: HTMLElement, target: OpenFile) {
    element.scrollTop = target.previewScroll ?? 0;
  }

  async function openPreviewLink(href: string) {
    if (/^https?:\/\//i.test(href)) {
      await invoke('open_chat_link', { href }).catch((reason) => { error = String(reason); });
      return;
    }
    if (!file || busy) return;
    const destination = resolveMarkdownLink(file.path, href);
    if (!destination) return;
    if (destination.path !== file.path) {
      await openFile(destination.path);
      if (file?.path !== destination.path) return;
      if (isMarkdown) file.preview = true;
    }
    if (!destination.anchor) return;
    await tick();
    if (file?.path !== destination.path || !previewElement) return;
    const target = Array.from(previewElement.querySelectorAll('[id]'))
      .find((element) => element.id === destination.anchor);
    if (target) {
      target.scrollIntoView({ block: 'start' });
      return;
    }
    const seen = new Set<string>();
    for (const heading of Array.from(previewElement.querySelectorAll('h1, h2, h3, h4, h5, h6'))) {
      const base = markdownHeadingSlug(heading.textContent ?? '');
      let slug = base;
      for (let suffix = 1; seen.has(slug); suffix++) slug = base + '-' + suffix;
      seen.add(slug);
      if (slug === destination.anchor) {
        heading.scrollIntoView({ block: 'start' });
        break;
      }
    }
  }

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
  let viewMenuOpen = $state(false);
  let viewMenuButton: HTMLElement;
  let toolsMenuOpen = $state(false);
  let toolsMenuButton: HTMLElement;
  let settingsDialog: HTMLDialogElement;
  let settingsOpen = $state(false);
  let settingsStartAppearance = $state<Appearance>('system');
  let settingsSaved = false;
  let settingsSaving = $state(false);

  let providers = $state<Provider[]>([]);
  let timeout = $state(30);
  let providerError = $state('');
  let AgentPanel = $state.raw<typeof import('./AgentPanel.svelte').default>();
  let agentPanel = $state.raw<ReturnType<typeof import('./AgentPanel.svelte').default>>();
  let pendingPermissions = $state(0);
  let loadingAgent = $state(false);

  onMount(() => {
    try {
      const saved = Number(localStorage.getItem('agentrance-ide.response-timeout'));
      if (Number.isInteger(saved) && saved >= 1 && saved <= 1440) timeout = saved;
    } catch {
      // Use the session default.
    }
    void invoke<string | null>('load_ide_providers').then((raw) => {
      if (raw) providers = parseProviders(raw, false);
    }).catch((reason) => { providerError = String(reason); });
  });

  function restoreSetting(key: string, value: string | null) {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  }

  function restoreSettingsStorage(
    previousAppearance: string | null,
    previousTimeout: string | null,
    reason: unknown,
  ) {
    try {
      restoreSetting(appearanceKey, previousAppearance);
      restoreSetting('agentrance-ide.response-timeout', previousTimeout);
    } catch (restoreReason) {
      throw new Error(`Settings save failed (${String(reason)}); preference rollback failed (${String(restoreReason)}).`);
    }
    throw reason;
  }

  async function saveSettings(values: Provider[], minutes: number) {
    const previousAppearance = localStorage.getItem(appearanceKey);
    const previousTimeout = localStorage.getItem('agentrance-ide.response-timeout');
    try {
      localStorage.setItem(appearanceKey, appearance);
      localStorage.setItem('agentrance-ide.response-timeout', String(minutes));
    } catch (reason) {
      restoreSettingsStorage(previousAppearance, previousTimeout, reason);
    }
    if (values.length) {
      try {
        await invoke('save_ide_providers', { raw: JSON.stringify(values, null, 2) });
      } catch (reason) {
        restoreSettingsStorage(previousAppearance, previousTimeout, reason);
      }
      providers = values;
      providerError = '';
    }
    timeout = minutes;
    settingsSaved = true;
    settingsDialog.close();
  }

  function closeSettings() {
    if (settingsSaving) return;
    settingsDialog.close();
  }

  function cancelSettingsClose(event: Event) {
    if (settingsSaving) event.preventDefault();
  }

  function settingsClosed() {
    if (!settingsSaved) appearance = settingsStartAppearance;
    settingsOpen = false;
    settingsSaved = false;
    settingsSaving = false;
    toolsMenuButton.focus();
  }

  async function toggleAgent() {
    if (loadingAgent || (!listing && !(AgentPanel && agentVisible))) return;
    if (AgentPanel) {
      const show = !agentVisible;
      setPanelVisible('agent', show);
      if (show && pendingPermissions) agentPanel?.revealPending();
      return;
    }
    loadingAgent = true;
    try {
      AgentPanel = (await import('./AgentPanel.svelte')).default;
      setPanelVisible('agent', true);
    } catch (reason) {
      error = String(reason);
    } finally {
      loadingAgent = false;
    }
  }

  function openSettings() {
    toolsMenuOpen = false;
    settingsStartAppearance = appearance;
    settingsSaved = false;
    settingsDialog.showModal();
    settingsOpen = true;
  }

  function persistWorkspaceLayout() {
    try {
      localStorage.setItem(workspaceLayoutKey, JSON.stringify(workspaceLayout));
    } catch (reason) {
      error = String(reason);
    }
  }

  function setPanelVisible(panel: 'explorer' | 'terminal' | 'agent', visible: boolean) {
    workspaceLayout.hiddenPanels = visible
      ? workspaceLayout.hiddenPanels.filter((id) => id !== panel)
      : [...new Set([...workspaceLayout.hiddenPanels, panel])];
    persistWorkspaceLayout();
  }

  function toggleExplorer() {
    viewMenuOpen = false;
    if (narrow) narrowExplorerVisible = !narrowExplorerVisible;
    else setPanelVisible('explorer', !explorerVisible);
  }

  async function closeFile(path: string) {
    if (busy) return;
    const entry = openFiles.find((item) => item.path === path);
    if (!entry || closingPaths.has(path)) return;
    closingPaths = new Set(closingPaths).add(path);
    busy = true;
    error = '';
    try {
      if (entry.text !== entry.savedText && !(await invoke<boolean>('confirm_discard'))) return;
      const index = openFiles.findIndex((item) => item.path === path);
      if (index < 0) return;
      openFiles.splice(index, 1);
      if (activePath === path) {
        activePath = openFiles[Math.min(index, openFiles.length - 1)]?.path ?? '';
      }
    } catch (reason) {
      error = String(reason);
    } finally {
      const remaining = new Set(closingPaths);
      remaining.delete(path);
      closingPaths = remaining;
      busy = false;
    }
  }

  function handleTabKey(event: KeyboardEvent, path: string) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const index = openFiles.findIndex((entry) => entry.path === path);
    if (index < 0) return;
    let next = index;
    if (event.key === 'ArrowLeft') next = (index - 1 + openFiles.length) % openFiles.length;
    if (event.key === 'ArrowRight') next = (index + 1) % openFiles.length;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = openFiles.length - 1;
    activePath = openFiles[next].path;
    requestAnimationFrame(() => {
      const tabs = document.querySelectorAll<HTMLButtonElement>('.tab-select');
      tabs[next]?.focus();
    });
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
    if (event.key === 'Escape' && (fileMenuOpen || viewMenuOpen || toolsMenuOpen)) {
      event.preventDefault();
      const summary = toolsMenuOpen ? toolsMenuButton : viewMenuOpen ? viewMenuButton : fileMenuButton;
      fileMenuOpen = false;
      viewMenuOpen = false;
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
  let loadingTerminal = $state(false);

  onMount(() => {
    if (agentVisible) {
      void import('./AgentPanel.svelte').then((module) => { AgentPanel = module.default; })
        .catch((reason) => { error = String(reason); });
    }
    if (terminalVisible) {
      void import('./TerminalPanel.svelte').then((module) => { TerminalPanel = module.default; })
        .catch((reason) => { error = String(reason); });
    }
  });

  async function toggleTerminal() {
    if (loadingTerminal) return;
    if (terminalVisible || TerminalPanel) {
      setPanelVisible('terminal', !terminalVisible);
      return;
    }
    loadingTerminal = true;
    try {
      TerminalPanel = (await import('./TerminalPanel.svelte')).default;
      setPanelVisible('terminal', true);
    } catch (reason) {
      error = String(reason);
    } finally {
      loadingTerminal = false;
    }
  }

  function canDiscard() {
    const hasDirtyFile = openFiles.some((entry) => entry.text !== entry.savedText);
    return hasDirtyFile ? invoke<boolean>('confirm_discard') : Promise.resolve(true);
  }

  onMount(() => {
    const closeListener = getCurrentWindow().onCloseRequested(async (event) => {
      if (busy) {
        event.preventDefault();
        return;
      }
      busy = true;
      try {
        if (!(await canDiscard()) || (agentPanel?.hasLocalChatState() &&
            !(await invoke<boolean>('confirm_chat_close', { exiting: true })))) {
          event.preventDefault();
        }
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
    if (busy) return;
    if (openFiles.some((entry) => entry.path === path)) {
      activePath = path;
      return;
    }
    busy = true;
    error = '';
    try {
      const [text, Editor] = await Promise.all([
        invoke<string>('read_file', { path }),
        MonacoEditor ?? import('./MonacoEditor.svelte').then((module) => module.default),
      ]);
      MonacoEditor = Editor;
      openFiles.push({ path, initialText: text, savedText: text, text });
      activePath = path;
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
        openFiles = [];
        activePath = '';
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
    <details name="application-menu" bind:open={viewMenuOpen} onfocusout={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) viewMenuOpen = false;
    }}>
      <summary bind:this={viewMenuButton}>View</summary>
      <div class="menu-items">
        <button onclick={toggleExplorer}>{explorerVisible ? 'Hide Explorer' : 'Show Explorer'}</button>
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
    <button class="icon-button" aria-label={explorerVisible ? 'Hide Explorer' : 'Show Explorer'}
      aria-pressed={explorerVisible} title={explorerVisible ? 'Hide Explorer' : 'Show Explorer'}
      onclick={toggleExplorer}>
      <PanelLeft size={16} aria-hidden="true" />
    </button>
    {#each commands as command (command.id)}
      {@const Icon = command.icon}
      <button class="icon-button" disabled={!command.enabled()} aria-label={command.label}
        title={command.label + ' (' + modifier + '+' + command.key.toUpperCase() + ')'}
        onclick={() => runCommand(command)}>
        <Icon size={16} aria-hidden="true" />
      </button>
    {/each}
    <button class="icon-button" aria-label="Terminal" aria-pressed={terminalVisible}
      title="Toggle Terminal" disabled={(!listing && !terminalVisible) || loadingTerminal} onclick={toggleTerminal}>
      <TerminalIcon size={16} aria-hidden="true" />
    </button>
    <button class="icon-button agent-toggle" aria-label={pendingPermissions
      ? 'Agent Chat, ' + pendingPermissions + ' pending approvals' : 'Agent Chat'}
      aria-pressed={agentVisible} title={listing ? 'Toggle Agent Chat' : 'Open a project to use Agent Chat'}
      disabled={(!listing && !agentVisible) || loadingAgent} onclick={toggleAgent}>
      <MessagesSquare size={16} aria-hidden="true" />
      {#if pendingPermissions}<span class="approval-count" aria-hidden="true">{pendingPermissions}</span>{/if}
    </button>
  </div>
</header>

{#if error}<p class="workspace-error" role="alert">{error}</p>{/if}

<main class:narrow>
  <DockSplit axis="horizontal" label="Resize Explorer panel" firstMin={180}
    secondMin={(terminalVisible ? 346 : 240) + (agentVisible ? 246 : 0)}
    bind:ratio={workspaceLayout.tree.ratio} firstVisible={explorerVisible} secondVisible={true}
    onResizeEnd={persistWorkspaceLayout}>
    {#snippet first()}
      <aside aria-labelledby="explorer" aria-busy={busy} hidden={!explorerVisible}>
    <h2 id="explorer">Explorer</h2>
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
    {/snippet}
    {#snippet second()}
      <DockSplit axis="horizontal" label="Resize Agent Chat panel"
        firstMin={terminalVisible ? 346 : 240} secondMin={240}
        bind:ratio={workspaceLayout.tree.second.ratio} firstVisible={true}
        secondVisible={agentVisible} onResizeEnd={persistWorkspaceLayout}>
        {#snippet first()}
          <DockSplit axis="vertical" label="Resize Terminal panel" firstMin={220} secondMin={120}
            bind:ratio={workspaceLayout.tree.second.first.ratio} firstVisible={true}
            secondVisible={terminalVisible} onResizeEnd={persistWorkspaceLayout}>
            {#snippet first()}
              <section class="workspace" aria-label="Editor">
    <div class="editor-area">
      {#if openFiles.length}
        <div class="document-tabs" role="tablist" aria-label="Open files">
          {#each openFiles as openFile (openFile.path)}
            {@const Icon = fileIcon(openFile.path)}
            <div class="document-tab" class:active={activePath === openFile.path}
              role="presentation">
              <button class="tab-select" role="tab" aria-selected={activePath === openFile.path}
                tabindex={activePath === openFile.path ? 0 : -1}
                title={openFile.path}
                onkeydown={(event) => handleTabKey(event, openFile.path)}
                onclick={() => { activePath = openFile.path; }}>
                <Icon size={14} aria-hidden="true" />
                <span>{openFile.path.split(/[\\/]/).at(-1)}</span>
                {#if openFile.text !== openFile.savedText}<span class="dirty" aria-label="Unsaved">•</span>{/if}
              </button>
              <button class="tab-close" aria-label={'Close ' + openFile.path}
                disabled={closingPaths.has(openFile.path)}
                title={'Close ' + openFile.path} onclick={() => void closeFile(openFile.path)}>
                <X size={13} aria-hidden="true" />
              </button>
            </div>
          {/each}
        </div>
      {/if}
      {#if file && MonacoEditor}
        {#if isMarkdown}
          <div class="preview-controls">
            <span>{file.preview ? 'Preview' : 'Source'}</span>
            <button class="icon-button" disabled={loadingPreview} onclick={toggleMarkdownPreview}
              aria-label={file.preview ? 'Show Markdown Source' : 'Show Markdown Preview'}
              title={file.preview ? 'Show Markdown Source' : 'Show Markdown Preview'}>
              {#if file.preview}<Code size={16} aria-hidden="true" />{:else}<Eye size={16} aria-hidden="true" />{/if}
            </button>
          </div>
        {/if}
        <div class="source-view" hidden={!!file.preview}>
          <MonacoEditor path={file.path} initialText={file.initialText} openPaths={openFiles.map((entry) => entry.path)}
            readOnly={busy} {theme}
            onChange={(changedPath, text) => {
              const changedFile = openFiles.find((entry) => entry.path === changedPath);
              if (changedFile) changedFile.text = text;
            }} />
        </div>
        {#if file.preview && MarkdownPreview}
          {#key file.path}
            {@const previewFile = file}
            <!-- svelte-ignore a11y_no_noninteractive_tabindex (Make the scrollable preview keyboard-focusable.) -->
            <section class="markdown-preview" aria-label="Markdown preview" tabindex="0"
              bind:this={previewElement} use:restorePreviewScroll={previewFile}
              onscroll={(event) => { previewFile.previewScroll = event.currentTarget.scrollTop; }}>
              <MarkdownPreview text={previewFile.text} onLink={openPreviewLink} linkPolicy="project" />
            </section>
          {/key}
        {/if}
      {:else}
        <p class="empty">Select a file in Explorer to edit it.</p>
      {/if}
    </div>
              </section>
            {/snippet}
            {#snippet second()}
              {#if TerminalPanel}
                <TerminalPanel project={listing?.project ?? null} visible={terminalVisible} {theme} />
              {/if}
            {/snippet}
          </DockSplit>
        {/snippet}
        {#snippet second()}
          {#if AgentPanel}
            <AgentPanel bind:this={agentPanel} project={listing?.project ?? null} projectBusy={busy} {providers} {timeout}
              visible={agentVisible} onSettings={openSettings}
              onPending={(count) => { pendingPermissions = count; }} />
          {/if}
        {/snippet}
      </DockSplit>
    {/snippet}
  </DockSplit>
</main>

<dialog bind:this={settingsDialog} aria-labelledby="settings-title"
  oncancel={cancelSettingsClose} onclose={settingsClosed}>
  <div class="settings-titlebar">
    <h2 id="settings-title">Settings</h2>
    <button class="settings-close" type="button" aria-label="Close Settings"
      title="Close Settings" disabled={settingsSaving} onclick={closeSettings}>
      <X size={16} aria-hidden="true" />
    </button>
  </div>
  <div class="settings-content">
    <div class="setting-row">
      <label for="appearance">Appearance</label>
      <select id="appearance" value={appearance} onchange={(event) =>
        setAppearance(event.currentTarget.value as Appearance)}>
        <option value="system">System</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </select>
    </div>
    {#if providerError}<p class="error" role="alert">{providerError}</p>{/if}
    <ProviderSettings initial={providers} {timeout} open={settingsOpen}
      onSave={saveSettings} onSavingChange={(saving) => { settingsSaving = saving; }} />
  </div>
  <div class="settings-footer">
    <button class="settings-save" type="submit" form="provider-settings" disabled={settingsSaving}>
      {settingsSaving ? 'Saving…' : 'Save'}
    </button>
    <button class="settings-cancel" type="button" disabled={settingsSaving} onclick={closeSettings}>
      Cancel
    </button>
  </div>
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
    width: min(38rem, calc(100% - 2rem));
    max-height: 85vh;
    padding: 0;
    color: var(--text);
    background: var(--surface-panel);
    border: 1px solid var(--border);
    border-radius: var(--control-radius);
  }
  dialog[open] { display: flex; flex-direction: column; }
  dialog::backdrop { background: rgb(0 0 0 / 45%); }
  .settings-titlebar, .settings-footer {
    display: flex;
    flex: none;
    align-items: center;
    padding: .5rem .75rem;
    background: var(--surface-chrome);
  }
  .settings-titlebar { justify-content: space-between; border-bottom: 1px solid var(--border); }
  .settings-footer { justify-content: flex-end; gap: .5rem; border-top: 1px solid var(--border); }
  .settings-content { flex: 1; min-height: 0; overflow-y: auto; padding: .75rem; }
  .settings-close {
    display: grid;
    place-items: center;
    flex: none;
    box-sizing: border-box;
    width: var(--toolbar-control-size);
    height: var(--toolbar-control-size);
    padding: 0;
    border: 0;
    border-radius: var(--control-radius);
    background: transparent;
  }
  .settings-close:hover:not(:disabled) { background: var(--hover); }
  .setting-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    padding-bottom: .75rem;
  }
  .setting-row select { padding: .25rem .4rem; }
  .settings-footer button {
    background: var(--button-surface);
    padding: .3rem .7rem;
    border: 1px solid var(--border);
    border-radius: var(--control-radius);
  }
  .settings-footer .settings-save { background: var(--accent); color: var(--surface-editor); }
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
  .icon-button:disabled { opacity: .32; cursor: not-allowed; }
  main { position: relative; flex: 1; min-height: 0; display: flex; }
  aside {
    flex: 1;
    width: 100%;
    box-sizing: border-box;
    overflow: auto;
    padding: .9rem;
    background: var(--surface-panel);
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
  .agent-toggle { position: relative; }
  .approval-count {
    position: absolute; top: 0; right: -3px;
    min-width: 1em; padding: 0 .15em; border-radius: 3px;
    font-size: 10px; background: #efc675; color: #283441;
  }
  .icon-button[aria-pressed="true"] { background: var(--selection); }
  .editor-area { display: flex; flex: 1; flex-direction: column; min-height: 0; }
  .source-view:not([hidden]) { display: flex; flex: 1; flex-direction: column; min-height: 0; }
  .preview-controls {
    display: flex; align-items: center; justify-content: flex-end;
    gap: var(--control-gap); padding-inline: var(--control-gap);
    border-bottom: 1px solid var(--border); color: var(--text-secondary);
  }
  .markdown-preview { flex: 1; min-height: 0; overflow: auto; padding: 1rem; }
  .workspace { display: flex; flex: 1; flex-direction: column; min-width: 0; }
  .document-tabs {
    display: flex;
    align-items: stretch;
    min-height: 30px;
    overflow-x: auto;
    border-bottom: 1px solid var(--border);
    background: var(--surface-chrome);
  }
  .document-tab {
    display: flex;
    flex: 0 1 12rem;
    min-width: 6rem;
    max-width: 18rem;
    border-right: 1px solid var(--border);
  }
  .document-tab.active { background: var(--surface-editor); box-shadow: inset 0 -2px var(--accent); }
  .tab-select {
    display: flex;
    flex: 1;
    min-width: 0;
    align-items: center;
    gap: var(--control-gap);
    padding: 4px 6px;
    border: 0;
    background: transparent;
    text-align: left;
  }
  .tab-select span:nth-of-type(1) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .tab-close {
    display: grid;
    place-items: center;
    flex: none;
    width: 24px;
    margin: 3px 2px;
    border: 0;
    border-radius: var(--control-radius);
    background: transparent;
  }
  .tab-close:hover { background: var(--hover); }
  .dirty { color: var(--accent); font-weight: 700; }
  .empty { margin: auto; }
  p { color: var(--text-secondary); }
  .error { color: var(--error); }
  .workspace-error {
    flex: none;
    margin: 0;
    padding: 4px 8px;
    border-bottom: 1px solid var(--border);
    color: var(--error);
    background: var(--surface-panel);
  }

  @media (max-width: 700px) {
    aside {
      position: absolute;
      z-index: 20;
      top: 0;
      bottom: 0;
      left: 0;
      width: min(16rem, 70%);
      border-right: 1px solid var(--border);
      box-shadow: 4px 0 12px rgb(0 0 0 / 18%);
    }
    main.narrow > :global(.agent-panel:not([hidden])) {
      position: absolute;
      z-index: 19;
      top: 0;
      right: 0;
      bottom: 0;
      width: min(22rem, 78%);
      box-shadow: -4px 0 12px rgb(0 0 0 / 18%);
    }
  }
</style>
