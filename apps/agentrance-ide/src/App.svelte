<script lang="ts">
  import { invoke } from '@tauri-apps/api/core';
  import { getCurrentWindow } from '@tauri-apps/api/window';
  import { onMount, tick, untrack } from 'svelte';
  import { Code, Eye, FolderClosed, FolderOpen, PanelLeft, Save, SaveAll, Terminal as TerminalIcon, MessagesSquare, X } from '@lucide/svelte';

  import { parseProviders, type Provider } from '@agentrance/providers';
  import DockSplit from './DockSplit.svelte';
  import ProviderSettings from './ProviderSettings.svelte';
  import { markdownHeadingSlug, resolveMarkdownLink } from './markdownLinks';
  import { readWorkspaces, writeWorkspaces, type Workspace, type WorkspaceLayout, type WorkspaceTab } from './workspaces';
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

  const workspaceLayoutKey = 'agentrance-ide.workspace-layout';

  function defaultWorkspaceLayout(): WorkspaceLayout {
    return { version: 2, explorerHidden: false, explorerRatio: 0.26 };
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
      const validRatio = (value: unknown, fallback: number) =>
        typeof value === 'number' && Number.isFinite(value) && value >= 0.1 && value <= 0.9 ? value : fallback;
      if (!isRecord(parsed)) return defaults;
      if (parsed.version === 2) {
        return {
          version: 2,
          explorerHidden: typeof parsed.explorerHidden === 'boolean'
            ? parsed.explorerHidden : defaults.explorerHidden,
          explorerRatio: validRatio(parsed.explorerRatio, defaults.explorerRatio),
        };
      }
      if (parsed.version === 1 && isRecord(parsed.tree) &&
          parsed.tree.type === 'split' && parsed.tree.id === 'root' &&
          parsed.tree.axis === 'horizontal') {
        const explorerHidden = Array.isArray(parsed.hiddenPanels) &&
          parsed.hiddenPanels.includes('explorer');
        return {
          version: 2,
          explorerHidden,
          explorerRatio: validRatio(parsed.tree.ratio, defaults.explorerRatio),
        };
      }
      return defaults;
    } catch {
      return defaults;
    }
  }

  let workspaceLayout = $state(readWorkspaceLayout());

  type Entry = { name: string; directory: boolean };
  type Listing = { project: string; entries: Entry[]; partial: boolean };

  let listing = $state<Listing | null>(null);
  let workspaces = $state(readWorkspaces());
  let deferredTabs = $state<{ index: number; tab: WorkspaceTab; reason: string }[]>([]);
  type FolderState = { expanded: boolean; entries?: Entry[]; partial?: boolean; error?: string };
  let folders = $state<Record<string, FolderState>>({});
  let projectRevision = 0;
  let busy = $state(false);
  let error = $state('');

  type OpenFile = { path: string; initialText: string; savedText: string; text: string; preview?: boolean; previewScroll?: number };
  type Turn = { role: 'user' | 'assistant'; text: string };
  type SavedTranscript = [{ id: string; name: string; providerId: string; project: string }, Turn[]];
  type ChatView = ReturnType<typeof import('./AgentChat.svelte').default>;
  type ChatInstance = {
    id: number;
    name: string;
    sessionId?: string;
    hasTranscript?: boolean;
    providerId?: string;
    pending: number;
    project?: string;
    saved?: SavedTranscript;
    view?: ChatView;
    canEnd: boolean;
    ending: boolean;
  };
  type CanvasItem =
    | { key: string; kind: 'document'; path: string }
    | { key: 'terminal'; kind: 'terminal' }
    | { key: string; kind: 'chat'; chatId: number };
  let MonacoEditor = $state.raw<typeof import('./MonacoEditor.svelte').default>();
  let MarkdownPreview = $state.raw<typeof import('./MarkdownContent.svelte').default>();
  let AgentChatComponent = $state.raw<typeof import('./AgentChat.svelte').default>();
  let loadingPreview = $state(false);
  let loadingAgent = $state(false);
  let agentLoadPromise: Promise<void> | undefined;
  let previewElement = $state<HTMLElement>();
  let openFiles = $state<OpenFile[]>([]);
  let file = $derived(openFiles.find((entry) => entry.path === activePath) ?? null);
  let activePath = $state('');
  let canvasItems = $state<CanvasItem[]>([]);
  let activeCanvasKey = $state<string | null>(null);
  let workspacePickerOpen = $state(false);
  let activeCanvasItem = $derived(canvasItems.find((item) => item.key === activeCanvasKey) ?? null);
  let chats = $state<ChatInstance[]>([]);
  let nextChatId = 0;
  let pendingPermissions = $derived(chats.reduce((total, chat) => total + chat.pending, 0));
  let dirty = $derived(file !== null && file.text !== file.savedText);
  let isMarkdown = $derived(file !== null && /\.(md|markdown)$/i.test(file.path));
  let narrowExplorerVisible = $state(false);
  let explorerVisible = $derived(narrow
    ? narrowExplorerVisible
    : !workspaceLayout.explorerHidden);
  let showWorkspacePicker = $derived(workspacePickerOpen || !listing);
  let agentVisible = $derived(!showWorkspacePicker && activeCanvasItem?.kind === 'chat');
  let terminalVisible = $derived(!showWorkspacePicker && activeCanvasItem?.kind === 'terminal');
  let closingPaths = $state(new Set<string>());

  function selectCanvasItem(key: string) {
    const item = canvasItems.find((entry) => entry.key === key);
    if (!item) return;
    workspacePickerOpen = false;
    activeCanvasKey = key;
    if (item.kind === 'document') activePath = item.path;
  }

  function chatDisplayName(chat: ChatInstance) {
    const baseName = (entry: ChatInstance) =>
      entry.name === 'New Chat' ? `New Chat ${entry.id}` : entry.name;
    const base = baseName(chat);
    if (!chats.some((entry) => entry.id !== chat.id && baseName(entry) === base)) return base;
    let label = `${base} (${chat.id})`;
    while (chats.some((entry) => entry.id !== chat.id && baseName(entry) === label)) {
      label += ` (${chat.id})`;
    }
    return label;
  }

  function canvasPanelId(item: CanvasItem) {
    if (item.kind === 'document') return 'canvas-view-document';
    if (item.kind === 'terminal') return 'canvas-view-terminal';
    return `canvas-view-chat:${item.chatId}`;
  }

  function addCanvasItem(item: CanvasItem) {
    if (!canvasItems.some((entry) => entry.key === item.key)) canvasItems.push(item);
    selectCanvasItem(item.key);
  }

  function handleCanvasTabKey(event: KeyboardEvent, key: string) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const index = canvasItems.findIndex((item) => item.key === key);
    if (index < 0) return;
    const next = event.key === 'ArrowLeft' ? (index - 1 + canvasItems.length) % canvasItems.length
      : event.key === 'ArrowRight' ? (index + 1) % canvasItems.length
      : event.key === 'Home' ? 0 : canvasItems.length - 1;
    selectCanvasItem(canvasItems[next].key);
    requestAnimationFrame(() => {
      document.querySelectorAll<HTMLButtonElement>('.canvas-tab-select')[next]?.focus();
    });
  }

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
      enabled: () => !busy && !showWorkspacePicker && activeCanvasItem?.kind === 'document' && dirty, run: saveFile,
    },
    {
      id: 'file.saveAll', label: 'Save All', key: 's', shift: true, icon: SaveAll,
      enabled: () => !busy && openFiles.some((entry) => entry.text !== entry.savedText), run: saveAllFiles,
    },
  ];
  let fileMenuOpen = $state(false);
  let fileMenuButton: HTMLElement;
  let viewMenuOpen = $state(false);
  let viewMenuButton: HTMLElement;
  let toolsMenuOpen = $state(false);
  let toolsMenuButton: HTMLElement;
  let settingsDialog: HTMLDialogElement;
  let newChatDialog: HTMLDialogElement;
  let newChatProviderId = $state('');
  let newChatStartChatId = $state<number | null>(null);
  let newChatBusy = $state(false);
  let newChatError = $state('');
  let settingsOpen = $state(false);
  let settingsStartAppearance = $state<Appearance>('system');
  let settingsSaved = false;
  let settingsSaving = $state(false);

  let providers = $state<Provider[]>([]);
  let timeout = $state(30);
  let providerError = $state('');
  let newChatProviderAvailable = $derived(providers.some((provider) => provider.id === newChatProviderId));
  let chatPickerOpen = $state(false);
  let chatPickerMode = $state<'menu' | 'history'>('menu');
  let chatPickerItems = $derived(chats.filter((chat) =>
    !canvasItems.some((item) => item.kind === 'chat' && item.chatId === chat.id)));
  let chatHistory = $state<{ id: string; name: string; preview: string }[]>([]);
  let chatHistoryBusy = $state(false);
  let chatHistoryError = $state('');
  let chatHistoryRequest = 0;
  let chatActionError = $state('');
  let chatPickerButton: HTMLButtonElement;
  let chatPickerTop = $state(0);

  $effect(() => {
    if (providers.length && !providers.some((provider) => provider.id === newChatProviderId)) {
      newChatProviderId = providers[0].id;
    }
  });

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

  async function ensureAgentChatComponent() {
    if (AgentChatComponent) return;
    if (!agentLoadPromise) {
      loadingAgent = true;
      agentLoadPromise = import('./AgentChat.svelte')
        .then((module) => { AgentChatComponent = module.default; })
        .catch((reason) => {
          error = String(reason);
          throw reason;
        })
        .finally(() => {
          loadingAgent = false;
          agentLoadPromise = undefined;
        });
    }
    await agentLoadPromise;
  }

  function toggleChatPicker() {
    if (busy) return;
    if (chatPickerOpen) {
      chatPickerOpen = false;
      return;
    }
    chatPickerMode = 'menu';
    chatHistory = [];
    chatHistoryError = '';
    chatActionError = '';
    chatPickerTop = chatPickerButton.getBoundingClientRect().bottom + 4;
    chatPickerOpen = true;
  }

  function invalidateChatHistory() {
    chatHistoryRequest++;
    chatHistory = [];
    chatHistoryError = '';
    chatHistoryBusy = false;
    chatActionError = '';
    if (chatPickerMode === 'history') {
      chatPickerOpen = false;
      chatPickerMode = 'menu';
    }
  }

  async function createChat(saved?: SavedTranscript, expectedProject?: string, providerId?: string) {
    if ((!listing && !saved) || (expectedProject !== undefined && listing?.project !== expectedProject)) return;
    if (!saved && !providerId) return;
    await ensureAgentChatComponent();
    if (expectedProject !== undefined && listing?.project !== expectedProject) return;
    const id = ++nextChatId;
    const chat: ChatInstance = {
      id,
      name: saved?.[0].name ?? 'New Chat',
      sessionId: saved?.[0].id,
      hasTranscript: !!saved?.[1].length,
      providerId: saved?.[0].providerId ?? providerId,
      project: saved?.[0].project,
      pending: 0,
      saved,
      canEnd: true,
      ending: false,
    };
    chats.push(chat);
    addCanvasItem({ key: `chat:${id}`, kind: 'chat', chatId: id });
    return chat;
  }

  function openNewChatDialog(chatId?: number) {
    chatPickerOpen = false;
    newChatStartChatId = chatId ?? null;
    newChatProviderId = chats.find((chat) => chat.id === chatId)?.providerId
      ?? providers[0]?.id
      ?? '';
    newChatBusy = false;
    newChatError = '';
    newChatDialog.showModal();
  }

  function closeNewChatDialog() {
    if (newChatBusy) return;
    newChatDialog.close();
  }

  function newChatDialogClosed() {
    newChatStartChatId = null;
    newChatBusy = false;
    newChatError = '';
  }

  function configureProvidersFromNewChat() {
    closeNewChatDialog();
    openSettings();
  }

  async function startChatFromDialog(event: SubmitEvent) {
    event.preventDefault();
    if (!newChatProviderAvailable || newChatBusy || !listing) return;
    newChatBusy = true;
    newChatError = '';
    const providerId = newChatProviderId;
    const root = listing.project;
    try {
      if (busy) {
        newChatError = 'The project is busy. Try again when the current operation finishes.';
        return;
      }
      let chatId = newChatStartChatId;
      if (chatId === null) {
        const chat = await createChat(undefined, root, providerId);
        if (!chat) {
          newChatError = 'The project changed before the chat could be started. Try again.';
          return;
        }
        chatId = chat.id;
        newChatStartChatId = chatId;
      }
      await tick();
      const chat = chats.find((entry) => entry.id === chatId);
      if (!chat?.view) {
        newChatError = 'This chat is not ready to start yet. Try again.';
        return;
      }
      if (busy) {
        newChatError = 'The project is busy. Try again when the current operation finishes.';
        return;
      }
      if (listing?.project !== root) {
        newChatError = 'The project changed before the chat could be started. Try again.';
        return;
      }
      const startError = chat.view.startWithProvider(providerId, root);
      if (startError) {
        newChatError = startError;
        return;
      }
      chat.providerId = providerId;
      newChatDialog.close();
    } catch (reason) {
      newChatError = String(reason);
    } finally {
      newChatBusy = false;
    }
  }

  function selectChatFromPicker(id: number) {
    const chat = chats.find((entry) => entry.id === id);
    if (chat) addCanvasItem({ key: `chat:${id}`, kind: 'chat', chatId: id });
    chatPickerOpen = false;
  }

  async function showChatHistory() {
    if (!listing || chatHistoryBusy) return;
    const root = listing.project;
    chatPickerMode = 'history';
    chatHistory = [];
    chatHistoryError = '';
    chatHistoryBusy = true;
    const request = ++chatHistoryRequest;
    try {
      const history = await invoke<{ id: string; name: string; preview: string }[]>(
        'list_chat_history', { project: root },
      );
      if (request !== chatHistoryRequest || listing?.project !== root) return;
      chatHistory = history;
    } catch (reason) {
      if (request === chatHistoryRequest && listing?.project === root) {
        chatHistoryError = String(reason);
      }
    } finally {
      if (request === chatHistoryRequest) chatHistoryBusy = false;
    }
  }

  async function openSavedChat(id: string) {
    if (!listing || chatHistoryBusy) return;
    const root = listing.project;
    const request = ++chatHistoryRequest;
    const existing = chats.find((chat) => chat.sessionId === id && chat.project === root);
    if (existing) {
      addCanvasItem({ key: `chat:${existing.id}`, kind: 'chat', chatId: existing.id });
      chatPickerOpen = false;
      return;
    }
    if (chats.some((chat) => chat.sessionId === id)) {
      chatHistoryError = 'This chat belongs to a different project.';
      return;
    }
    chatHistoryBusy = true;
    chatHistoryError = '';
    try {
      const saved = await invoke<SavedTranscript>('read_chat_history', { id });
      if (request !== chatHistoryRequest || listing?.project !== root) return;
      if (saved[0].project !== root) {
        chatHistoryError = 'This chat belongs to a different project.';
        return;
      }
      const chat = await createChat(saved, root);
      if (request === chatHistoryRequest && listing?.project === root && chat) {
        chatPickerOpen = false;
      }
    } catch (reason) {
      if (request === chatHistoryRequest && listing?.project === root) {
        chatHistoryError = String(reason);
      }
    } finally {
      if (request === chatHistoryRequest) chatHistoryBusy = false;
    }
  }

  async function endChat(id: number) {
    const chat = chats.find((entry) => entry.id === id);
    if (!chat || chat.ending) return;
    chatActionError = '';
    if (!chat.canEnd || !chat.view) {
      chatActionError = 'Wait for this chat to finish changing its agent or model before ending it.';
      return;
    }
    chat.ending = true;
    try {
      const result = await chat.view.requestClose();
      if (result === 'closed') {
        removeCanvasItem(`chat:${id}`);
        chats = chats.filter((entry) => entry.id !== id);
      } else if (result === 'busy') {
        chatActionError = 'This chat is busy. Try ending it again in a moment.';
      } else if (typeof result === 'object') {
        chatActionError = result.error;
      }
    } finally {
      if (chats.includes(chat)) chat.ending = false;
    }
  }

  function closeCanvasItem(key: string) {
    const item = canvasItems.find((entry) => entry.key === key);
    if (!item) return;
    if (item.kind === 'document') {
      void closeFile(item.path);
      return;
    }
    removeCanvasItem(key);
  }

  function removeCanvasItem(key: string) {
    const index = canvasItems.findIndex((item) => item.key === key);
    if (index < 0) return;
    canvasItems.splice(index, 1);
    let focusKey = activeCanvasKey === key ? null : activeCanvasKey;
    if (activeCanvasKey === key) {
      const next = canvasItems[Math.min(index, canvasItems.length - 1)];
      activeCanvasKey = next?.key ?? null;
      if (next?.kind === 'document') activePath = next.path;
      focusKey = next?.key ?? null;
    }
    void tick().then(() => {
      const focusTarget = focusKey
        ? document.getElementById(`canvas-tab-${focusKey}`)
        : document.getElementById('workspace-canvas');
      focusTarget?.focus();
    });
  }

  function openSettings() {
    if (busy) return;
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

  function setExplorerVisible(visible: boolean) {
    workspaceLayout.explorerHidden = !visible;
    persistWorkspaceLayout();
  }

  function toggleExplorer() {
    viewMenuOpen = false;
    if (narrow) narrowExplorerVisible = !narrowExplorerVisible;
    else setExplorerVisible(!explorerVisible);
  }

  async function closeFile(path: string) {
    if (busy) return;
    const entry = openFiles.find((item) => item.path === path);
    if (!entry || closingPaths.has(path)) return;
    closingPaths = new Set(closingPaths).add(path);
    busy = true;
    error = '';
    try {
      if (!(await confirmUnsavedFiles([entry]))) return;
      const index = openFiles.findIndex((item) => item.path === path);
      if (index < 0) return;
      openFiles.splice(index, 1);
      if (activePath === path) {
        activePath = openFiles[Math.min(index, openFiles.length - 1)]?.path ?? '';
      }
      removeCanvasItem(`document:${path}`);
    } catch (reason) {
      error = String(reason);
    } finally {
      const remaining = new Set(closingPaths);
      remaining.delete(path);
      closingPaths = remaining;
      busy = false;
    }
  }

  function runCommand(command: (typeof commands)[number]) {
    if (!command.enabled()) return;
    if (fileMenuOpen) {
      fileMenuOpen = false;
      fileMenuButton.focus();
    }
    void command.run();
  }

  function closeWorkspacePicker() {
    workspacePickerOpen = false;
    void tick().then(() => {
      (document.getElementById(`canvas-tab-${activeCanvasKey}`) ?? document.getElementById('workspace-canvas'))?.focus();
    });
  }

  function handleShortcut(event: KeyboardEvent) {
    if (settingsDialog?.open || newChatDialog?.open) return;
    if (event.key === 'Escape' && chatPickerOpen) {
      event.preventDefault();
      chatPickerOpen = false;
      chatPickerButton.focus();
      return;
    }
    if (event.key === 'Escape' && (fileMenuOpen || viewMenuOpen || toolsMenuOpen)) {
      event.preventDefault();
      const summary = toolsMenuOpen ? toolsMenuButton : viewMenuOpen ? viewMenuButton : fileMenuButton;
      fileMenuOpen = false;
      viewMenuOpen = false;
      toolsMenuOpen = false;
      summary.focus();
      return;
    }
    if (event.key === 'Escape' && workspacePickerOpen && listing && !busy) {
      event.preventDefault();
      closeWorkspacePicker();
      return;
    }
    const primaryModifier = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    if (!primaryModifier || event.isComposing || event.altKey) return;
    if (event.target instanceof Element && event.target.closest('.terminal-screen')) return;
    const command = commands.find(({ key, shift }) => key === event.key.toLowerCase() && !!shift === event.shiftKey);
    if (!command) return;
    event.preventDefault();
    if (!event.repeat) runCommand(command);
  }

  let terminalAutoStart = $state(true);
  let TerminalPanel = $state.raw<typeof import('./TerminalPanel.svelte').default>();
  let terminalPanel = $state.raw<ReturnType<typeof import('./TerminalPanel.svelte').default>>();
  let loadingTerminal = $state(false);

  async function toggleTerminal() {
    if (busy || loadingTerminal) return;
    if (terminalVisible) {
      removeCanvasItem('terminal');
      return;
    }
    if (TerminalPanel) {
      addCanvasItem({ key: 'terminal', kind: 'terminal' });
      return;
    }
    loadingTerminal = true;
    try {
      TerminalPanel = (await import('./TerminalPanel.svelte')).default;
      addCanvasItem({ key: 'terminal', kind: 'terminal' });
    } catch (reason) {
      error = String(reason);
    } finally {
      loadingTerminal = false;
    }
  }

  async function confirmUnsavedFiles(entries: OpenFile[]) {
    const changed = entries.filter((entry) => entry.text !== entry.savedText);
    if (!changed.length) return true;
    const decision = await invoke<'save' | 'discard' | 'cancel'>('confirm_unsaved_files', { count: changed.length });
    if (decision === 'discard') return true;
    if (decision !== 'save') return false;
    await writeFiles(changed);
    return true;
  }

  onMount(() => {
    const closeListener = getCurrentWindow().onCloseRequested(async (event) => {
      if (busy) {
        event.preventDefault();
        return;
      }
      busy = true;
      try {
        if (!(await confirmUnsavedFiles(openFiles)) || (chats.some((chat) => chat.view?.hasLocalChatState()) &&
            !(await invoke<boolean>('confirm_chat_close', { exiting: true })))) {
          event.preventDefault();
          return;
        }
        saveWorkspace();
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
      addCanvasItem({ key: `document:${path}`, kind: 'document', path });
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
      addCanvasItem({ key: `document:${path}`, kind: 'document', path });
    } catch (reason) {
      error = String(reason);
    } finally {
      busy = false;
    }
  }

  async function writeFiles(entries: OpenFile[]) {
    const failures: string[] = [];
    for (const entry of entries) {
      const text = entry.text;
      if (text === entry.savedText) continue;
      try {
        await invoke('save_file', { path: entry.path, original: entry.savedText, text });
        entry.savedText = text;
      } catch (reason) {
        failures.push(`${entry.path}: ${String(reason)}`);
      }
    }
    if (failures.length) throw new Error(failures.join('\n'));
  }

  async function saveFiles(entries: OpenFile[]) {
    if (busy) return;
    busy = true;
    error = '';
    try {
      await writeFiles(entries);
    } catch (reason) {
      error = String(reason);
    } finally {
      busy = false;
    }
  }

  function saveFile() {
    if (file && dirty) return saveFiles([file]);
  }

  function saveAllFiles() {
    return saveFiles(openFiles);
  }

  function saveWorkspace() {
    if (!listing) return;
    const project = listing.project;
    const layout = { ...workspaceLayout };
    const tabs: WorkspaceTab[] = [];
    let activeIndex = -1;
    for (const item of canvasItems) {
      let tab: WorkspaceTab;
      if (item.kind === 'chat') {
        const chat = chats.find((entry) => entry.id === item.chatId);
        if (!chat || (chat.project && chat.project !== listing.project)) continue;
        if (chat.sessionId && chat.hasTranscript) {
          tab = { kind: 'chat', sessionId: chat.sessionId };
        } else if (chat.providerId) {
          tab = { kind: 'new-chat', providerId: chat.providerId };
        } else continue;
      } else if (item.kind === 'document') {
        const document = openFiles.find((entry) => entry.path === item.path);
        tab = { kind: 'document', path: item.path, preview: document?.preview };
      } else {
        tab = { kind: 'terminal' };
      }
      if (item.key === activeCanvasKey) activeIndex = tabs.length;
      tabs.push(tab);
    }
    untrack(() => {
      const selected = tabs[activeIndex];
      deferredTabs = deferredTabs.filter(({ tab }) => !tabs.some((open) => {
        if (tab.kind === 'document' && open.kind === 'document') return tab.path === open.path;
        if (tab.kind === 'chat' && open.kind === 'chat') return tab.sessionId === open.sessionId;
        return tab.kind === 'terminal' && open.kind === 'terminal';
      }));
      for (const { index, tab } of deferredTabs) tabs.splice(index, 0, tab);
      const workspace: Workspace = {
        project, tabs, activeIndex: selected ? tabs.indexOf(selected) : -1, layout,
      };
      const index = workspaces.findIndex((entry) => entry.project === workspace.project);
      if (index < 0) workspaces.unshift(workspace);
      else workspaces[index] = workspace;
      try {
        writeWorkspaces(workspaces);
      } catch (reason) {
        error = String(reason);
      }
    });
  }

  $effect(() => {
    if (!busy) saveWorkspace();
  });

  async function restoreWorkspace(workspace?: Workspace) {
    deferredTabs = [];
    if (!workspace) return;
    let selected: string | undefined;
    for (const [index, tab] of workspace.tabs.entries()) {
      try {
        if (tab.kind === 'document' && typeof tab.path === 'string') {
          const text = await invoke<string>('read_file', { path: tab.path });
          MonacoEditor ??= (await import('./MonacoEditor.svelte')).default;
          if (tab.preview) MarkdownPreview ??= (await import('./MarkdownContent.svelte')).default;
          openFiles.push({ path: tab.path, initialText: text, savedText: text, text, preview: tab.preview });
          addCanvasItem({ key: `document:${tab.path}`, kind: 'document', path: tab.path });
        } else if (tab.kind === 'chat' && typeof tab.sessionId === 'string') {
          const saved = await invoke<SavedTranscript>('read_chat_history', { id: tab.sessionId });
          if (saved[0].project !== listing?.project) throw new Error("This chat belongs to a different project.");
          await createChat(saved, workspace.project);
        } else if (tab.kind === 'new-chat' && typeof tab.providerId === 'string') {
          await createChat(undefined, workspace.project, tab.providerId);
        } else if (tab.kind === 'terminal') {
          const Panel = TerminalPanel ?? (await import('./TerminalPanel.svelte')).default;
          terminalAutoStart = false;
          TerminalPanel = Panel;
          addCanvasItem({ key: 'terminal', kind: 'terminal' });
        } else continue;
        if (index === workspace.activeIndex) selected = activeCanvasKey ?? undefined;
      } catch (reason) {
        deferredTabs.push({ index, tab, reason: String(reason) });
      }
    }
    if (selected) selectCanvasItem(selected);
    else if (workspace.activeIndex === -1) activeCanvasKey = null;

  }

  async function openProject(savedProject?: string) {
    if (busy || newChatBusy || loadingTerminal) return;
    if (savedProject && listing?.project === savedProject) {
      closeWorkspacePicker();
      return;
    }
    busy = true;
    error = '';
    try {
      const selected = await invoke<string | null>('select_project', { savedProject });
      if (!selected) return;
      if (selected === listing?.project) {
        closeWorkspacePicker();
        return;
      }
      if (!(await confirmUnsavedFiles(openFiles))) return;
      const needsConfirmation = terminalPanel?.hasLiveSession() ||
        chats.some((chat) => chat.view?.needsWorkspaceSwitchConfirmation());
      if (needsConfirmation && !(await invoke<boolean>('confirm_workspace_switch'))) return;
      const result = await invoke<Listing>('open_project', { savedProject: selected });
      const previous = workspaces.find((entry) => entry.project === result.project);
      saveWorkspace();
      invalidateChatHistory();
      chatPickerOpen = false;
      await Promise.allSettled(chats.filter((chat) => chat.sessionId).map((chat) =>
        invoke('close_chat', { id: chat.sessionId })));
      chats = [];
      TerminalPanel = undefined;
      terminalAutoStart = true;
      openFiles = [];
      activePath = '';
      canvasItems = [];
      activeCanvasKey = null;
      workspacePickerOpen = false;
      folders = {};
      projectRevision++;
      workspaceLayout = previous ? { ...previous.layout } : readWorkspaceLayout();
      listing = result;
      await tick();
      await restoreWorkspace(previous);
    } catch (reason) {
      error = String(reason);
    } finally {
      busy = false;
    }
  }

  async function forgetWorkspace(path: string) {
    if (busy || listing?.project === path) return;
    busy = true;
    try {
      await invoke('forget_saved_project', { path });
      const remaining = workspaces.filter((workspace) => workspace.project !== path);
      writeWorkspaces(remaining);
      workspaces = remaining;
      error = '';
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
            {command.label}<kbd>{modifier}+{command.shift ? 'Shift+' : ''}{command.key.toUpperCase()}</kbd>
          </button>
        {/each}
        <button disabled={busy || !listing} onclick={async () => {
          fileMenuOpen = false;
          workspacePickerOpen = true;
          await tick();
          document.getElementById('workspace-picker-back')?.focus();
        }}>Workspaces…</button>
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
        <button disabled={busy} onclick={openSettings}>Settings…</button>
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
        title={command.label + ' (' + modifier + '+' + (command.shift ? 'Shift+' : '') + command.key.toUpperCase() + ')'}
        onclick={() => runCommand(command)}>
        <Icon size={16} aria-hidden="true" />
      </button>
    {/each}
    <button class="icon-button" aria-label="Terminal" aria-pressed={terminalVisible}
      title="Toggle Terminal" disabled={busy || !listing || loadingTerminal} onclick={toggleTerminal}>
      <TerminalIcon size={16} aria-hidden="true" />
    </button>
    <div class="chat-launcher" onfocusout={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) chatPickerOpen = false;
    }}>
      <button class="icon-button agent-toggle" bind:this={chatPickerButton} aria-label={pendingPermissions
        ? 'Agent Chat, ' + pendingPermissions + ' pending approvals' : 'Agent Chat'}
        class:active={agentVisible} aria-haspopup="true" aria-expanded={chatPickerOpen}
        aria-controls="chat-picker" title={listing ? 'Open or select a chat' : 'Open a project to use Agent Chat'}
        disabled={busy || (!listing && !chats.length) || loadingAgent} onclick={toggleChatPicker}>
        <MessagesSquare size={16} aria-hidden="true" />
        {#if pendingPermissions}<span class="approval-count" aria-hidden="true">{pendingPermissions}</span>{/if}
      </button>
      {#if chatPickerOpen}
        <div class="chat-picker" id="chat-picker" role="group" aria-label="Chat options"
          style={`--chat-picker-top:${chatPickerTop}px;top:${chatPickerTop}px;`}>
          {#if chatPickerMode === 'menu'}
            <button disabled={!listing || busy || loadingAgent} onclick={() => openNewChatDialog()}>New Chat</button>
            {#each chatPickerItems as chat (chat.id)}
              <div class="chat-picker-row">
                <button class="chat-picker-select" title={chat.project ?? chat.name}
                  onclick={() => selectChatFromPicker(chat.id)}>
                  {chatDisplayName(chat)}
                  {#if chat.pending}<span class="picker-pending">{chat.pending}</span>{/if}
                </button>
                <button class="chat-picker-end" title="End this chat session"
                  aria-label={'End chat ' + chatDisplayName(chat)}
                  disabled={!chat.canEnd || chat.ending}
                  onclick={() => void endChat(chat.id)}>End</button>
              </div>
            {/each}
            {#if chatActionError}<p role="alert">{chatActionError}</p>{/if}
            <button disabled={!listing || busy || chatHistoryBusy} onclick={showChatHistory}>Chat History…</button>
          {:else}
            <div class="chat-picker-heading">
              <button onclick={() => { chatPickerMode = 'menu'; }}>‹ Back</button>
              <strong>Chat History</strong>
            </div>
            {#if chatHistoryError}
              <p role="alert">{chatHistoryError}</p>
            {:else if chatHistoryBusy}
              <p role="status">Loading history…</p>
            {:else if !chatHistory.length}
              <p>No saved chats for this project.</p>
            {/if}
            {#each chatHistory as entry (entry.id)}
              <button title={entry.preview} disabled={chatHistoryBusy} onclick={() => openSavedChat(entry.id)}>
                <strong>{entry.name}</strong><span class="history-preview">{entry.preview}</span>
              </button>
            {/each}
          {/if}
        </div>
      {/if}
    </div>
  </div>
</header>

{#if error}<p class="workspace-error" role="alert">{error}</p>{/if}
{#if deferredTabs.length && !busy}
  <details class="workspace-restore-issues">
    <summary>{deferredTabs.length} workspace {deferredTabs.length === 1 ? 'tab could' : 'tabs could'} not reopen</summary>
    <p>The IDE will retry these tabs the next time you open the workspace.</p>
    <ul>
      {#each deferredTabs as { index, tab, reason } (index)}
        {@const name = tab.kind === 'document' ? tab.path :
          tab.kind === 'chat' ? 'Chat ' + tab.sessionId :
          tab.kind === 'new-chat' ? 'New chat (' + tab.providerId + ')' : 'Terminal'}
        <li><span><strong>{name}</strong> {reason}</span>
          <button aria-label={'Remove ' + name + ' from workspace'} onclick={() => {
            deferredTabs = deferredTabs.filter((entry) => entry.index !== index);
            saveWorkspace();
          }}>Remove</button>
        </li>
      {/each}
    </ul>
  </details>
{/if}

<main class:narrow>
  <DockSplit axis="horizontal" label="Resize Explorer panel" firstMin={180}
    secondMin={320}
    bind:ratio={workspaceLayout.explorerRatio} firstVisible={explorerVisible} secondVisible={true}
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
      <section class="canvas" id="workspace-canvas" aria-label="Workspace canvas" tabindex="-1">
        {#if showWorkspacePicker}
          <!-- svelte-ignore a11y_no_noninteractive_element_interactions (Escape returns from any focused picker control.) -->
          <section class="workspace-picker" aria-labelledby="workspaces-heading" onkeydown={(event) => {
            if (event.key === 'Escape' && workspacePickerOpen && listing && !busy) {
              event.preventDefault();
              closeWorkspacePicker();
            }
          }}>
            <h2 id="workspaces-heading">Workspaces</h2>
            {#if listing}
              <button id="workspace-picker-back" disabled={busy} onclick={closeWorkspacePicker}>Back to Project</button>
            {/if}
            <button class="workspace-open" disabled={busy} onclick={() => openProject()}><FolderOpen size={16} aria-hidden="true" /> Open Project…</button>
            {#if workspaces.length}
              <ul>
                {#each workspaces as workspace (workspace.project)}
                  <li><button class="workspace-entry" disabled={busy} onclick={() => openProject(workspace.project)}>
                    <strong>{workspace.project.split(/[\\/]/).filter(Boolean).at(-1) ?? workspace.project}{workspace.project === listing?.project ? ' (current)' : ''}</strong>
                    <span>{workspace.project}</span>
                  </button>
                  {#if workspace.project !== listing?.project}
                    <button disabled={busy} onclick={() => forgetWorkspace(workspace.project)}
                      aria-label={'Forget workspace ' + workspace.project}>Forget</button>
                  {/if}</li>
                {/each}
              </ul>
            {/if}
          </section>
        {:else if !activeCanvasItem}
          <p class="canvas-empty">Select a file in Explorer or open a tool from the toolbar.</p>
        {/if}
        {#if canvasItems.length}
          <div class="canvas-tabs" role="tablist" aria-label="Canvas views">
            {#each canvasItems as item (item.key)}
              {@const chat = item.kind === 'chat' ? chats.find((entry) => entry.id === item.chatId) : undefined}
              {@const label = item.kind === 'document'
                ? item.path.split(/[\\/]/).at(-1) ?? item.path
                : item.kind === 'terminal' ? 'Terminal'
                : chat ? chatDisplayName(chat) : 'Chat'}
              {@const Icon = item.kind === 'document'
                ? fileIcon(item.path)
                : item.kind === 'terminal' ? TerminalIcon : MessagesSquare}
              <div class="canvas-tab" class:active={!showWorkspacePicker && activeCanvasKey === item.key} role="presentation">
                <button class="canvas-tab-select" id={'canvas-tab-' + item.key}
                  role="tab" aria-selected={!showWorkspacePicker && activeCanvasKey === item.key}
                  aria-controls={canvasPanelId(item)} tabindex={activeCanvasKey === item.key ? 0 : -1}
                  title={item.kind === 'document' ? item.path : chat?.project ?? label}
                  onkeydown={(event) => handleCanvasTabKey(event, item.key)}
                  onclick={() => selectCanvasItem(item.key)}>
                  <Icon size={14} aria-hidden="true" />
                  <span>{label}</span>
                  {#if item.kind === 'document' && openFiles.find((entry) => entry.path === item.path)?.text !==
                      openFiles.find((entry) => entry.path === item.path)?.savedText}
                    <span class="dirty" aria-label="Unsaved">•</span>
                  {/if}
                  {#if chat?.pending}<span class="canvas-pending" aria-label={chat.pending + ' pending approvals'}>
                    {chat.pending}
                  </span>{/if}
                </button>
                <button class="canvas-tab-close"
                  aria-label={item.kind === 'document' ? 'Close ' + label : 'Hide ' + label + ' view'}
                  title={item.kind === 'document' ? 'Close document'
                    : item.kind === 'terminal' ? 'Hide Terminal; its process continues'
                    : 'Hide chat; its session continues'}
                  disabled={item.kind === 'document' && closingPaths.has(item.path)}
                  onclick={() => closeCanvasItem(item.key)}>
                  <X size={13} aria-hidden="true" />
                </button>
              </div>
            {/each}
          </div>
        {/if}
        <div class="canvas-view" id="canvas-view-document" role="tabpanel" tabindex="0"
          aria-label="Code document" hidden={showWorkspacePicker || activeCanvasItem?.kind !== 'document'}>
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
          {/if}
        </div>
        <div class="canvas-view" id="canvas-view-terminal" role="tabpanel" tabindex="0"
          aria-label="Terminal" hidden={!terminalVisible}>
          {#if TerminalPanel}<TerminalPanel bind:this={terminalPanel} project={listing?.project ?? null} visible={terminalVisible} autoStart={terminalAutoStart} {theme} />{/if}
        </div>
        {#each chats as chat (chat.id)}
          <div class="canvas-view" id={'canvas-view-chat:' + chat.id} role="tabpanel" tabindex="0"
            aria-label={chatDisplayName(chat)} hidden={!agentVisible || activeCanvasItem?.kind !== 'chat' || activeCanvasItem.chatId !== chat.id}>
            {#if AgentChatComponent}
              <AgentChatComponent bind:this={chat.view} project={listing?.project ?? null} projectBusy={busy}
                {providers} {timeout} saved={chat.saved} onSettings={openSettings}
                onStartRequest={() => openNewChatDialog(chat.id)}
                onEnd={() => void endChat(chat.id)}
                visible={agentVisible && activeCanvasItem?.kind === 'chat' && activeCanvasItem.chatId === chat.id}
                onState={(state) => {
                  chat.name = state.name;
                  chat.pending = state.pending;
                  chat.project = state.project;
                  chat.sessionId = state.sessionId;
                  chat.hasTranscript = state.hasTranscript;
                  chat.canEnd = state.canEnd;
                }} />
            {/if}
          </div>
        {/each}
      </section>
    {/snippet}
  </DockSplit>
</main>

<dialog bind:this={newChatDialog} class="new-chat-dialog" aria-labelledby="new-chat-title"
  oncancel={(event) => { if (newChatBusy) event.preventDefault(); }} onclose={newChatDialogClosed}>
  <form class="new-chat-form" onsubmit={startChatFromDialog}>
    <h2 id="new-chat-title">{newChatStartChatId === null ? 'New Chat' : 'Start Chat'}</h2>
    {#if newChatError}<p class="error" role="alert">{newChatError}</p>{/if}
    {#if providerError}<p class="error" role="alert">{providerError}</p>{/if}
    {#if providers.length}
      <label for="new-chat-provider">Provider</label>
      <select id="new-chat-provider" bind:value={newChatProviderId} disabled={newChatBusy}>
        {#each providers as provider (provider.id)}
          <option value={provider.id}>{provider.name}</option>
        {/each}
      </select>
    {:else}
      <p>No providers are configured yet.</p>
      <button type="button" disabled={newChatBusy} onclick={configureProvidersFromNewChat}>
        Configure Providers…
      </button>
    {/if}
    <div class="new-chat-actions">
      <button type="button" disabled={newChatBusy} onclick={closeNewChatDialog}>Cancel</button>
      <button type="submit"
        disabled={!newChatProviderAvailable || newChatBusy || !listing || busy}>
        {newChatBusy ? 'Starting…' : 'Start'}
      </button>
    </div>
  </form>
</dialog>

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
  .new-chat-dialog { width: min(28rem, calc(100% - 2rem)); }
  .new-chat-form { display: flex; flex-direction: column; gap: .75rem; padding: 1rem; }
  .new-chat-form h2 { margin: 0; }
  .new-chat-form select { box-sizing: border-box; width: 100%; }
  .new-chat-actions { display: flex; justify-content: flex-end; gap: .5rem; }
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
  .agent-toggle.active { background: var(--selection); }
  .chat-launcher { position: relative; }
  .chat-picker {
    position: fixed;
    z-index: 30;
    right: 8px;
    display: grid;
    gap: 2px;
    min-width: 14rem;
    max-width: min(22rem, calc(100vw - 1rem));
    max-height: calc(100vh - var(--chat-picker-top) - 8px);
    max-height: max(0px, calc(100dvh - var(--chat-picker-top) - 8px));
    overflow-y: auto;
    padding: 4px;
    border: 1px solid var(--border);
    border-radius: var(--control-radius);
    background: var(--surface-panel);
    box-shadow: 0 4px 14px rgb(0 0 0 / 18%);
  }
  .chat-picker button {
    min-width: 0;
    padding: .4rem .5rem;
    border: 0;
    border-radius: var(--control-radius);
    background: transparent;
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .chat-picker button:hover { background: var(--hover); }
  .chat-picker-row { display: flex; min-width: 0; gap: 2px; }
  .chat-picker-row .chat-picker-select { display: flex; flex: 1; align-items: center; }
  .chat-picker-row .chat-picker-end { flex: none; }
  .chat-picker-heading { display: flex; align-items: center; gap: .5rem; padding: 2px 4px; }
  .chat-picker-heading button { padding: .2rem .35rem; }
  .chat-picker p { margin: .35rem .5rem; }
  .history-preview { display: block; color: var(--text-secondary); font-size: .9em; }
  .picker-pending, .canvas-pending {
    flex: none;
    margin-left: auto;
    padding: 0 .25em;
    border-radius: 3px;
    background: #efc675;
    color: #283441;
    font-size: .8em;
  }
  .canvas { display: flex; flex: 1; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; }
  .canvas-tabs {
    display: flex;
    flex: none;
    min-height: 32px;
    overflow-x: auto;
    border-bottom: 1px solid var(--border);
    background: var(--surface-chrome);
  }
  .canvas-tab {
    display: flex;
    flex: 0 1 10rem;
    align-items: stretch;
    min-width: 6rem;
    max-width: 14rem;
    border-inline-end: 1px solid var(--border);
  }
  .canvas-tab.active { background: var(--surface-editor); box-shadow: inset 0 -2px var(--accent); }
  .canvas-tab-select {
    display: flex;
    flex: 1;
    align-items: center;
    gap: var(--control-gap);
    min-width: 0;
    padding: 4px 8px;
    border: 0;
    background: transparent;
    text-align: left;
  }
  .canvas-tab-select span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .canvas-tab-close {
    display: grid;
    flex: none;
    place-items: center;
    width: 24px;
    margin: 3px 2px;
    padding: 0;
    border: 0;
    border-radius: var(--control-radius);
    background: transparent;
  }
  .canvas-tab-close:hover { background: var(--hover); }
  .workspace-picker { order: 1; flex: 1; min-height: 0; overflow: auto; padding: clamp(1rem, 5vw, 3rem); }
  .workspace-picker h2 { margin: 0 0 .75rem; font-size: 1.15rem; }
  .workspace-picker ul { list-style: none; padding: 0; max-width: 36rem; }
  .workspace-picker button { cursor: pointer; color: var(--text); background: var(--surface-editor); border: 1px solid var(--border); border-radius: var(--control-radius); padding: .5rem .75rem; font: inherit; }
  .workspace-picker button:hover:not(:disabled) { background: var(--hover); }
  .workspace-picker button:disabled { opacity: .6; cursor: default; }
  .workspace-picker li { display: flex; align-items: center; gap: .35rem; margin-bottom: .35rem; }
  .workspace-picker .workspace-entry { display: grid; flex: 1; min-width: 0; text-align: start; overflow-wrap: anywhere; }
  .canvas-empty { flex: 1; display: grid; place-items: center; color: var(--text-secondary); }
  .workspace-picker li span { color: var(--text-secondary); }
  .workspace-open { display: inline-flex; gap: .4rem; align-items: center; }
  .canvas-view:not([hidden]) { display: flex; flex: 1; min-width: 0; min-height: 0; overflow: hidden; }
  .source-view:not([hidden]) { display: flex; flex: 1; flex-direction: column; min-height: 0; }
  .preview-controls {
    display: flex; align-items: center; justify-content: flex-end;
    gap: var(--control-gap); padding-inline: var(--control-gap);
    border-bottom: 1px solid var(--border); color: var(--text-secondary);
  }
  .markdown-preview { flex: 1; min-height: 0; overflow: auto; padding: 1rem; }
  .dirty { color: var(--accent); font-weight: 700; }
  p { color: var(--text-secondary); }
  .error { color: var(--error); }
  .workspace-restore-issues {
    flex: none; max-height: 25vh; overflow: auto; padding: .4rem .6rem;
    border-bottom: 1px solid var(--border); background: var(--surface-panel);
  }
  .workspace-restore-issues summary { cursor: pointer; }
  .workspace-restore-issues ul { list-style: none; padding: 0; }
  .workspace-restore-issues li { display: flex; gap: .5rem; align-items: baseline; margin-block: .25rem; }
  .workspace-restore-issues li span { overflow-wrap: anywhere; }
  .workspace-restore-issues button { flex: none; }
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
  }
</style>
