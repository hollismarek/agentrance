<script lang="ts">
  import { invoke } from '@tauri-apps/api/core';
  import { listen } from '@tauri-apps/api/event';
  import { getCurrentWindow } from '@tauri-apps/api/window';
  import { onMount, tick, untrack } from 'svelte';
  import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Code, Eye, FilePlus, FolderClosed, FolderOpen, FolderPlus, Minimize2, PanelLeft, Save, SaveAll, Search, Square, Terminal as TerminalIcon, MessagesSquare, Trash2, X } from '@lucide/svelte';

  import { parseProviders, type Provider } from '@agentrance/providers';
  import DockSplit from './DockSplit.svelte';
  import DialogTitlebar from './DialogTitlebar.svelte';
  import ImagePreview from './ImagePreview.svelte';
  import ProviderSettings from './ProviderSettings.svelte';
  import ChatRoleFields from './ChatRoleFields.svelte';
  import ExtensionSettings from './ExtensionSettings.svelte';
  import { markdownHeadingSlug, resolveMarkdownLink } from './markdownLinks';
  import { chatTitle, defaultRoleBriefs, readWorkspaces, writeWorkspaces, type Workspace, type WorkspaceLayout, type WorkspaceTab, type ChatRole, type ChatBriefs } from './workspaces';
  import { zones, replaceZone, visibleDockTree, zoneEdge, type CanvasGroup, type DockNode, type DockEdge, type VisibleDockNode } from './canvasLayout';
  import { readReviews, reviewKey, reviewPacket, writeReviews, type ReviewRun, type ReviewReply } from './reviews';
  import { literalMatches, matchPreview, searchResultLimit, type FileMatch, type SearchResult } from './search';
  import { nextVisit, recordVisit, type FilePosition, type NavigationHistory, type NavigationLocation } from './navigationHistory';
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

  type OpenedFile = { kind: 'text' | 'raw'; text: string }
    | { kind: 'image'; source: string }
    | { kind: 'pdf'; data: string };
  type OpenFile = { media?: Extract<OpenedFile, { kind: 'image' | 'pdf' }>; raw?: boolean; imageZoom?: number; path: string; initialText: string; savedText: string; text: string; preview?: boolean; previewScroll?: number; navigation?: FilePosition };
  type Turn = { role: 'user' | 'assistant'; text: string };
  type SavedTranscript = [{ id: string; name: string; providerId: string; project: string }, Turn[]];
  type ChatView = ReturnType<typeof import('./AgentChat.svelte').default>;
  type ChatInstance = {
    id: number;
    name: string;
    sessionId?: string;
    providerId?: string;
    role?: ChatRole;
    briefs: ChatBriefs;
    customName?: string;
    pending: number;
    project?: string;
    saved?: SavedTranscript;
    view?: ChatView;
    canEnd: boolean;
    readiness?: string;
    ending: boolean;
  };
  type CanvasContent =
    | { key: string; kind: 'document'; path: string }
    | { key: 'terminal'; kind: 'terminal' }
    | { key: string; kind: 'chat'; chatId: number };
  type CanvasItem = CanvasContent & { group: CanvasGroup };
  let MonacoEditor = $state.raw<typeof import('./MonacoEditor.svelte').default>();
  let PdfPreview = $state.raw<typeof import('./PdfPreview.svelte').default>();
  let MarkdownPreview = $state.raw<typeof import('./MarkdownContent.svelte').default>();
  let AgentChatComponent = $state.raw<typeof import('./AgentChat.svelte').default>();
  let loadingPreview = $state(false);
  let loadingAgent = $state(false);
  let agentLoadPromise: Promise<void> | undefined;
  let openFiles = $state<OpenFile[]>([]);
  let file = $derived.by(() => {
    const item = activeCanvasItem;
    return item?.kind === 'document' ? openFiles.find((entry) => entry.path === item.path) ?? null : null;
  });
  let canvasItems = $state<CanvasItem[]>([]);
  let selectedKeys = $state<Record<number, string | null>>({});
  let focusedGroup = $state<CanvasGroup>(0);
  let canvasTree = $state<DockNode>({ kind: 'zone', id: 0 });
  let zoneIds = $derived(zones(canvasTree));
  let collapsedZones = $state<CanvasGroup[]>([]);
  let visibleTree = $derived(visibleDockTree(canvasTree, collapsedZones));
  const zoneElements = new Map<number, HTMLElement>();
  let zoneBounds = $state<Record<number, string>>({});
  let canvasGroupsElement: HTMLDivElement;
  type CanvasDrop = {
    group: CanvasGroup;
    edge: 'left' | 'right' | 'top' | 'bottom' | null;
    left: number;
    top: number;
    width: number;
    height: number;
  };
  type DockGuide = {
    group: CanvasGroup;
    left: number;
    top: number;
    size: number;
    canJoin: boolean;
    canSplit: boolean;
  };
  let draggedCanvasKey = $state<string | null>(null);
  let canvasDrop = $state<CanvasDrop | null>(null);
  let dockGuide = $state<DockGuide | null>(null);
  let tabDrop = $state<{ key: string; after: boolean } | null>(null);
  let activeCanvasKey = $derived(collapsedZones.includes(focusedGroup) ? null : selectedKeys[focusedGroup]);
  let workspacePickerOpen = $state(false);
  let activeCanvasItem = $derived(canvasItems.find((item) => item.key === activeCanvasKey) ?? null);
  let chats = $state<ChatInstance[]>([]);
  let nextChatId = 0;
  let pendingPermissions = $derived(chats.reduce((total, chat) => total + chat.pending, 0));
  let badgeUpdate = Promise.resolve();
  $effect(() => {
    const count = pendingPermissions;
    badgeUpdate = badgeUpdate.then(() => invoke<void>('set_pending_approval_badge', { count }))
      .catch((reason) => console.warn('Could not update the taskbar approval badge.', reason));
  });
  let navigationHistory = $state.raw<NavigationHistory>({ entries: [], index: -1 });
  let navigating = $state(false);
  const filePositions = new Map<string, FilePosition>();
  let canGoBack = $derived(nextVisit(navigationHistory, -1, locationAvailable) >= 0);
  let canGoForward = $derived(nextVisit(navigationHistory, 1, locationAvailable) >= 0);
  let dirty = $derived(file !== null && file.text !== file.savedText);
  let narrowExplorerVisible = $state(false);
  let explorerVisible = $derived(narrow
    ? narrowExplorerVisible
    : !workspaceLayout.explorerHidden);
  let showWorkspacePicker = $derived(workspacePickerOpen || !listing);
  let agentVisible = $derived(canvasItems.some((item) => item.kind === 'chat' && canvasItemVisible(item.key)));
  let terminalVisible = $derived(canvasItemVisible('terminal'));
  let closingPaths = $state(new Set<string>());

  function canvasItemVisible(key: string) {
    const item = canvasItems.find((entry) => entry.key === key);
    return !!item && !showWorkspacePicker && !collapsedZones.includes(item.group) && selectedKeys[item.group] === key;
  }

  function selectCanvasItem(key: string) {
    const item = canvasItems.find((entry) => entry.key === key);
    if (!item) return;
    workspacePickerOpen = false;
    if (collapsedZones.includes(item.group)) {
      collapsedZones = collapsedZones.filter((id) => id !== item.group);
    }
    focusedGroup = item.group;
    selectedKeys[item.group] = key;
    rememberLocation(item);
  }

  function collapseCanvasZone(group: CanvasGroup) {
    if (busy || collapsedZones.includes(group)) return;
    collapsedZones = [...collapsedZones, group];
    if (focusedGroup === group) {
      focusedGroup = zoneIds.find((id) => !collapsedZones.includes(id)) ?? group;
    }
    void tick().then(() => document.getElementById('restore-zone-' + group)?.focus());
  }

  function restoreCanvasZone(group: CanvasGroup) {
    if (busy || !collapsedZones.includes(group)) return;
    collapsedZones = collapsedZones.filter((id) => id !== group);
    focusedGroup = group;
    const key = selectedKeys[group];
    const item = canvasItems.find((entry) => entry.key === key);
    if (item) rememberLocation(item);
    void tick().then(() => {
      (key ? document.getElementById('canvas-tab-' + key) : zoneElements.get(group))?.focus();
    });
  }

  function focusCanvasView(key: string) {
    const item = canvasItems.find((entry) => entry.key === key);
    if (item && canvasItemVisible(key)) {
      focusedGroup = item.group;
      rememberLocation(item);
    }
  }

  function locationAvailable(location: NavigationLocation) {
    switch (location.kind) {
      case 'document': return !!listing;
      case 'chat': return chats.some(({ id }) => id === location.chatId);
      case 'terminal': return !!TerminalPanel;
    }
  }

  function snapshotLocation(location: NavigationLocation | undefined) {
    if (location?.kind !== 'document') return location;
    const position = filePositions.get(location.path);
    return position ? { ...location, position } : location;
  }

  function rememberLocation({ group: _group, ...location }: CanvasItem) {
    if (navigating) return;
    const current = navigationHistory.entries[navigationHistory.index];
    navigationHistory = recordVisit(navigationHistory, location, snapshotLocation(current));
  }

  function rememberFileJump(path: string, from: FilePosition, to: FilePosition) {
    if (navigating || activeCanvasKey !== `document:${path}`) return;
    const location = { key: `document:${path}`, kind: 'document' as const, path };
    const current = navigationHistory.entries[navigationHistory.index];
    const previous = current?.key === location.key ? { ...location, position: from } : snapshotLocation(current);
    navigationHistory = recordVisit(navigationHistory, { ...location, position: to }, previous);
  }

  async function revealLocation(location: NavigationLocation, reportExpiredMatch = false) {
    switch (location.kind) {
      case 'document': {
        await openFile(location.path);
        const document = openFiles.find(({ path }) => path === location.path);
        if (!document) return false;
        if (location.position && !document.media) {
          document.preview = false;
          document.navigation = { ...location.position };
          return true;
        }
        break;
      }
      case 'chat': {
        const chat = chats.find(({ id }) => id === location.chatId);
        if (!chat) return false;
        selectChatFromPicker(chat.id);
        if (location.match && chat.view) {
          chat.view.revealTranscriptMatch(location.match.query, location.match.occurrence);
          return true;
        }
        break;
      }
      case 'terminal':
        if (!TerminalPanel) return false;
        terminalAutoStart = false;
        addCanvasItem({ key: 'terminal', kind: 'terminal' });
        if (location.match) {
          await tick();
          if (terminalPanel?.revealScrollback(location.match.row, location.match.text)) return true;
          if (reportExpiredMatch) {
            searchError = 'Terminal output has changed. Run the search again.';
            return false;
          }
        }
        break;
    }
    await tick();
    document.getElementById('canvas-tab-' + location.key)?.focus();
    return true;
  }

  async function navigateHistory(step: -1 | 1) {
    if (busy || navigating) return;
    const entries = [...navigationHistory.entries];
    const index = navigationHistory.index;
    const current = snapshotLocation(entries[index]);
    if (current) entries[index] = current;
    navigating = true;
    try {
      let target = nextVisit({ entries, index }, step, locationAvailable);
      let currentIndex = index;
      while (target >= 0) {
        if (await revealLocation(entries[target])) {
          navigationHistory = { entries, index: target };
          return;
        }
        entries.splice(target, 1);
        if (target < currentIndex) currentIndex--;
        target = nextVisit({ entries, index: currentIndex }, step, locationAvailable);
      }
      navigationHistory = { entries, index: currentIndex };
    } finally {
      navigating = false;
    }
  }

  function splitCanvasZone(group: CanvasGroup, edge: DockEdge, key?: string) {
    if (busy || !zoneIds.includes(group) || collapsedZones.includes(group)) return;
    const id = Math.max(...zoneIds) + 1;
    const existing: DockNode = { kind: 'zone', id: group };
    const added: DockNode = { kind: 'zone', id };
    const before = edge === 'left' || edge === 'top';
    canvasTree = replaceZone(canvasTree, group, {
      kind: 'split', axis: edge === 'left' || edge === 'right' ? 'horizontal' : 'vertical',
      ratio: 0.5, first: before ? added : existing, second: before ? existing : added,
    })!;
    viewMenuOpen = false;
    workspacePickerOpen = false;
    if (key) moveCanvasItem(key, id);
    else {
      focusedGroup = id;
      void tick().then(() => zoneElements.get(id)?.focus());
    }
  }

  function pruneCanvasZone(group: CanvasGroup) {
    if (zoneIds.length < 2 || canvasItems.some((entry) => entry.group === group) ||
        deferredTabs.some(({ tab }) => tab.group === group)) return;
    canvasTree = replaceZone(canvasTree, group, null)!;
    collapsedZones = collapsedZones.filter((id) => id !== group);
    delete selectedKeys[group];
    if (focusedGroup === group) {
      focusedGroup = zones(canvasTree).find((id) => !collapsedZones.includes(id)) ?? zones(canvasTree)[0];
    }
  }

  function moveCanvasItem(key: string, group: CanvasGroup) {
    const item = canvasItems.find((entry) => entry.key === key);
    if (!item || busy || item.group === group || !zoneIds.includes(group)) return;
    const previousGroup = item.group;
    item.group = group;
    if (selectedKeys[previousGroup] === key) {
      selectedKeys[previousGroup] = canvasItems.find((entry) => entry.group === previousGroup)?.key ?? null;
    }
    selectCanvasItem(key);
    pruneCanvasZone(previousGroup);
    void tick().then(() => document.getElementById('canvas-tab-' + key)?.focus());
  }

  function startCanvasDrag(event: DragEvent, key: string) {
    if (busy || !event.dataTransfer) {
      event.preventDefault();
      return;
    }
    draggedCanvasKey = key;
    canvasDrop = null;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('application/x-agentrance-canvas-tab', key);
  }

  function endCanvasDrag() {
    draggedCanvasKey = null;
    canvasDrop = null;
    dockGuide = null;
    tabDrop = null;
  }

  function tabDropAt(event: DragEvent) {
    const source = canvasItems.find((item) => item.key === draggedCanvasKey);
    if (!source || busy) return null;
    const strip = zoneElements.get(source.group)?.querySelector<HTMLElement>('.canvas-tabs');
    if (!strip) return null;
    const rect = strip.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom) return null;
    const tabs = Array.from(strip.querySelectorAll<HTMLElement>('.canvas-tab'));
    for (const tab of tabs) {
      const bounds = tab.getBoundingClientRect();
      if (event.clientX <= bounds.right) {
        const key = tab.dataset.canvasKey;
        return key ? { key, after: event.clientX >= bounds.left + bounds.width / 2 } : null;
      }
    }
    const key = tabs.at(-1)?.dataset.canvasKey;
    return key ? { key, after: true } : null;
  }

  function reorderCanvasItem(key: string, targetKey: string, after: boolean) {
    const sourceIndex = canvasItems.findIndex((item) => item.key === key);
    const target = canvasItems.find((item) => item.key === targetKey);
    if (sourceIndex < 0 || !target || canvasItems[sourceIndex].group !== target.group || key === targetKey) return;
    const [item] = canvasItems.splice(sourceIndex, 1);
    const targetIndex = canvasItems.findIndex((entry) => entry.key === targetKey);
    canvasItems.splice(targetIndex + (after ? 1 : 0), 0, item);
  }

  function canvasDropAt(event: DragEvent): { guide: DockGuide; drop: CanvasDrop | null } | null {
    const source = canvasItems.find((item) => item.key === draggedCanvasKey);
    if (!source || busy || !canvasGroupsElement) return null;
    const bounds = canvasGroupsElement.getBoundingClientRect();
    for (const [group, pane] of zoneElements) {
      const rect = pane.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      if (event.clientX < rect.left || event.clientX > rect.right ||
          event.clientY < rect.top || event.clientY > rect.bottom) continue;
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const size = Math.min(38, rect.width / 3, rect.height / 3);
      const guideLeft = (rect.width - size * 3) / 2;
      const guideTop = (rect.height - size * 3) / 2;
      const canSplit = source.group !== group ||
        canvasItems.some((item) => item.group === group && item.key !== source.key) ||
        deferredTabs.some(({ tab }) => tab.group === group);
      const guide: DockGuide = {
        group, size, canSplit, canJoin: source.group !== group,
        left: rect.left - bounds.left + guideLeft,
        top: rect.top - bounds.top + guideTop,
      };
      const column = Math.floor((x - guideLeft) / size);
      const row = Math.floor((y - guideTop) / size);
      const guideHit = row >= 0 && row < 3 && column >= 0 && column < 3;
      let edge: DockEdge | null = null;
      if (guideHit) {
        if (row === 0 && column === 1) edge = 'top';
        else if (row === 1 && column === 0) edge = 'left';
        else if (row === 1 && column === 2) edge = 'right';
        else if (row === 2 && column === 1) edge = 'bottom';
        else if (row !== 1 || column !== 1) return { guide, drop: null };
      } else {
        const distances = [
          { edge: 'left' as const, value: x, limit: Math.min(rect.width * 0.25, 100) },
          { edge: 'right' as const, value: rect.width - x, limit: Math.min(rect.width * 0.25, 100) },
          { edge: 'top' as const, value: y, limit: Math.min(rect.height * 0.25, 100) },
          { edge: 'bottom' as const, value: rect.height - y, limit: Math.min(rect.height * 0.25, 100) },
        ].filter((entry) => entry.value <= entry.limit);
        distances.sort((a, b) => a.value / a.limit - b.value / b.limit);
        edge = distances[0]?.edge ?? null;
      }
      if ((edge && !guide.canSplit) || (!edge && !guide.canJoin)) return { guide, drop: null };
      const left = rect.left - bounds.left;
      const top = rect.top - bounds.top;
      const width = edge === 'left' || edge === 'right' ? rect.width / 2 : rect.width;
      const height = edge === 'top' || edge === 'bottom' ? rect.height / 2 : rect.height;
      return { guide, drop: {
        group, edge, width, height,
        left: left + (edge === 'right' ? width : 0),
        top: top + (edge === 'bottom' ? height : 0),
      } };
    }
    return null;
  }

  function dragCanvasOver(event: DragEvent) {
    const tabTarget = tabDropAt(event);
    tabDrop = tabTarget;
    if (tabTarget && event.dataTransfer) {
      dockGuide = null;
      canvasDrop = null;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      return;
    }
    const target = canvasDropAt(event);
    dockGuide = target?.guide ?? null;
    canvasDrop = target?.drop ?? null;
    if (!target?.drop || !event.dataTransfer) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
  }

  function dropCanvasTab(event: DragEvent) {
    const key = draggedCanvasKey;
    if (!key || event.dataTransfer?.getData('application/x-agentrance-canvas-tab') !== key) {
      endCanvasDrag();
      return;
    }
    const tabTarget = tabDropAt(event);
    if (tabTarget) {
      event.preventDefault();
      reorderCanvasItem(key, tabTarget.key, tabTarget.after);
      endCanvasDrag();
      void tick().then(() => document.getElementById('canvas-tab-' + key)?.focus());
      return;
    }
    const target = canvasDropAt(event)?.drop;
    if (!target) { endCanvasDrag(); return; }
    event.preventDefault();
    if (target.edge) splitCanvasZone(target.group, target.edge, key);
    else moveCanvasItem(key, target.group);
    endCanvasDrag();
  }

  function moveActiveCanvasItem(step = 1) {
    viewMenuOpen = false;
    const item = activeCanvasItem;
    if (!item || zoneIds.length < 2) return;
    const index = zoneIds.indexOf(item.group);
    moveCanvasItem(item.key, zoneIds[(index + step + zoneIds.length) % zoneIds.length]);
  }

  function measureZones() {
    if (!canvasGroupsElement) return;
    const root = canvasGroupsElement.getBoundingClientRect();
    const bounds: Record<number, string> = {};
    for (const [id, element] of zoneElements) {
      const rect = element.getBoundingClientRect();
      const strip = element.querySelector('.canvas-zone-header')?.getBoundingClientRect().height ?? 0;
      bounds[id] = `left:${rect.left - root.left}px;top:${rect.top - root.top + strip}px;width:${rect.width}px;height:${Math.max(0, rect.height - strip)}px`;
    }
    zoneBounds = bounds;
  }

  function trackZone(element: HTMLElement, id: number) {
    zoneElements.set(id, element);
    const observer = new ResizeObserver(measureZones);
    observer.observe(element);
    measureZones();
    return { destroy() {
      observer.disconnect();
      if (zoneElements.get(id) === element) zoneElements.delete(id);
    } };
  }

  $effect(() => {
    $state.snapshot(canvasTree);
    showWorkspacePicker;
    void tick().then(measureZones);
  });

  function canvasPanelPlacement(key: string) {
    const group = canvasItems.find((item) => item.key === key)?.group;
    return group === undefined ? undefined : zoneBounds[group];
  }

  function chatDisplayName(chat: ChatInstance) {
    const baseName = (entry: ChatInstance) =>
      chatTitle(entry.name === 'New Chat'
        ? providers.find((provider) => provider.id === entry.providerId)?.name ?? `New Chat ${entry.id}`
        : entry.name, entry.role, entry.customName);
    const base = baseName(chat);
    if (!chats.some((entry) => entry.id !== chat.id && baseName(entry) === base)) return base;
    let label = `${base} (${chat.id})`;
    while (chats.some((entry) => entry.id !== chat.id && baseName(entry) === label)) {
      label += ` (${chat.id})`;
    }
    return label;
  }

  function zoneLabel(group: CanvasGroup) {
    const items = canvasItems.filter((item) => item.group === group);
    const item = items.find((entry) => entry.key === selectedKeys[group]) ?? items[0];
    if (!item) return 'Empty zone';
    const chat = item.kind === 'chat' ? chats.find((entry) => entry.id === item.chatId) : undefined;
    const name = item.kind === 'document' ? item.path.split(/[\\/]/).at(-1) ?? item.path
      : item.kind === 'terminal' ? 'Terminal' : chat ? chatDisplayName(chat) : 'Chat';
    return items.length > 1 ? `${name} +${items.length - 1}` : name;
  }

  function zonePending(group: CanvasGroup) {
    return canvasItems.reduce((total, item) => item.group === group && item.kind === 'chat'
      ? total + (chats.find((chat) => chat.id === item.chatId)?.pending ?? 0) : total, 0);
  }

  function canvasPanelId(item: CanvasItem) {
    return 'canvas-view-' + item.key;
  }

  function addCanvasItem(item: CanvasContent, group = focusedGroup) {
    if (!canvasItems.some((entry) => entry.key === item.key)) canvasItems.push({ ...item, group });
    selectCanvasItem(item.key);
  }

  function handleCanvasTabKey(event: KeyboardEvent, key: string) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const item = canvasItems.find((entry) => entry.key === key);
    if (!item) return;
    if (event.altKey && event.shiftKey && !busy && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      const group = canvasItems.filter((entry) => entry.group === item.group);
      const index = group.indexOf(item);
      const next = index + (event.key === 'ArrowLeft' ? -1 : 1);
      event.preventDefault();
      if (next >= 0 && next < group.length) {
        reorderCanvasItem(key, group[next].key, next > index);
        void tick().then(() => document.getElementById('canvas-tab-' + key)?.focus());
      }
      return;
    }
    if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault();
      selectCanvasItem(key);
      moveActiveCanvasItem(event.key === 'ArrowLeft' ? -1 : 1);
      return;
    }
    const group = canvasItems.filter((entry) => entry.group === item.group);
    const index = group.indexOf(item);
    const next = event.key === 'ArrowLeft' ? (index - 1 + group.length) % group.length
      : event.key === 'ArrowRight' ? (index + 1) % group.length
      : event.key === 'Home' ? 0 : group.length - 1;
    event.preventDefault();
    const target = group[next].key;
    selectCanvasItem(target);
    void tick().then(() => document.getElementById('canvas-tab-' + target)?.focus());
  }

  async function toggleFilePreview(path: string) {
    const target = openFiles.find((entry) => entry.path === path);
    if (!target || loadingPreview) return;
    selectCanvasItem(`document:${path}`);
    if (/\.svg$/i.test(path) || target.preview || MarkdownPreview) {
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

  async function openPreviewLink(href: string, source: OpenFile) {
    if (/^https?:\/\//i.test(href)) {
      await invoke('open_chat_link', { href }).catch((reason) => { error = String(reason); });
      return;
    }
    if (busy) return;
    focusCanvasView('document:' + source.path);
    const destination = resolveMarkdownLink(source.path, href);
    if (!destination) return;
    if (destination.path !== source.path) {
      await openFile(destination.path);
      const target = openFiles.find((entry) => entry.path === destination.path);
      if (target && /\.(md|markdown)$/i.test(target.path)) target.preview = true;
    }
    if (!destination.anchor) return;
    await tick();
    const previewElement = document.getElementById('canvas-view-document:' + destination.path)
      ?.querySelector('.markdown-preview');
    if (!previewElement) return;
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
  let newChatRole = $state<ChatRole>();
  let newChatName = $state<string>();
  let newChatBriefs = $state<ChatBriefs>({});
  let newChatBusy = $state(false);
  let newChatError = $state('');
  let settingsOpen = $state(false);
  let settingsStartAppearance = $state<Appearance>('system');
  let settingsSaved = false;
  let settingsSaving = $state(false);
  let extensionTesting = $state(false);

  let providers = $state<Provider[]>([]);
  let timeout = $state(30);
  let providerError = $state('');
  let newChatProviderAvailable = $derived(providers.some((provider) => provider.id === newChatProviderId));
  let reviewDialog: HTMLDialogElement;
  let reviews = $state(readReviews());
  let reviewOrigin = $state<{ project: string; id: string; name: string }>();
  let reviewSynopsis = $state('');
  let replaceReview = $state(false);
  let reviewSelection = $state<number[]>([]);
  let reviewRun = $derived(reviewOrigin ? reviews[reviewKey(reviewOrigin.project, reviewOrigin.id)] : undefined);
  let reviewPending = $derived(reviewRun?.replies.some((reply) => reply.status === 'Reviewing') ?? false);
  let reviewCoder = $derived(chats.find((chat) =>
    chat.sessionId === reviewOrigin?.id && chat.project === reviewOrigin?.project));


  $effect(() => {
    try { writeReviews(reviews); }
    catch (reason) { error = 'Could not save review state: ' + String(reason); }
  });

  function openReview(chat: ChatInstance) {
    if (busy || !chat.sessionId || !chat.project || chat.project !== listing?.project) return;
    reviewOrigin = { project: chat.project, id: chat.sessionId, name: chatDisplayName(chat) };
    reviewSynopsis = '';
    replaceReview = false;
    reviewSelection = [];
    reviewDialog.showModal();
  }

  function reviewButtonLabel(chat: ChatInstance) {
    const run = chat.project && chat.sessionId ? reviews[reviewKey(chat.project, chat.sessionId)] : undefined;
    if (!run) return 'Request Review…';
    const pending = run.replies.filter((reply) => reply.status === 'Reviewing').length;
    const completed = run.replies.filter((reply) => reply.status === 'Completed').length;
    return `Reviews · ${pending} pending · ${completed}/${run.replies.length} complete…`;
  }

  function requestReview(event: SubmitEvent) {
    event.preventDefault();
    const origin = reviewOrigin;
    if (!origin || !reviewCoder || busy || reviewPending || reviewRun?.feedbackStatus === 'Sending' ||
        listing?.project !== origin.project || !reviewSynopsis.trim() ||
        (reviewRun && reviewRun.feedbackStatus !== 'Sent' && !replaceReview)) return;
    const recipients = reviewCandidates.filter((chat) => reviewSelection.includes(chat.id));
    if (!recipients.length) return;
    const key = reviewKey(origin.project, origin.id);
    reviews[key] = {
      synopsis: reviewSynopsis, packet: '', feedbackStatus: '',
      replies: recipients.map((chat) => ({
        sessionId: chat.sessionId!, name: chatDisplayName(chat), status: 'Reviewing', text: '',
      })),
    };
    const run = reviews[key];
    const dispatched = new Set<string>();
    for (const [index, chat] of recipients.entries()) {
      const reply = run.replies[index];
      void dispatchReview(run, reply, chat, undefined, () => {
        dispatched.add(reply.sessionId);
        if (dispatched.size === recipients.length && reviewRun === run && reviewDialog.open) reviewDialog.close();
      });
    }
  }

  async function dispatchReview(run: ReviewRun, reply: ReviewReply, chat: ChatInstance, previousPacket?: string, onDispatched?: () => void) {
    try {
      const readiness = chat.ending ? 'Busy' : chat.view?.compareAvailability() ?? 'Disconnected';
      if (readiness !== 'Ready' || !chat.view) {
        reply.status = 'Skipped · ' + readiness;
        return;
      }
      const brief = chat.briefs.reviewer ?? defaultRoleBriefs.reviewer;
      const result = await chat.view.sendReviewPrompt(
        `${brief}

Review the following change synopsis without modifying the project:

${run.synopsis}`,
        onDispatched,
      );
      Object.assign(reply, result);
    } catch (reason) {
      reply.status = 'Failed · ' + String(reason);
    } finally {
      if (!run.replies.some((entry) => entry.status === 'Reviewing')) {
        run.packet = previousPacket === undefined ? reviewPacket(run.replies)
          : previousPacket + '\n\nRetry result:\n\n' + reviewPacket([reply]);
      }
    }
  }

  function canRetryReviewReply(reply: ReviewReply) {
    return !busy && !reviewPending && !reviewRun?.feedbackStatus &&
      /^(Skipped|Failed|Interrupted)/.test(reply.status) &&
      reviewCandidates.some((chat) => chat.sessionId === reply.sessionId && chat.readiness === 'Ready');
  }

  function retryReviewReply(reply: ReviewReply) {
    const run = reviewRun;
    const chat = reviewCandidates.find((entry) => entry.sessionId === reply.sessionId);
    if (!run || !chat || !canRetryReviewReply(reply)) return;
    const previousPacket = run.packet === reviewPacket(run.replies) ? undefined : run.packet;
    reply.status = 'Reviewing';
    void dispatchReview(run, reply, chat, previousPacket);
  }

  async function sendReviewFeedback() {
    const run = reviewRun;
    const coder = reviewCoder?.view;
    const origin = reviewOrigin;
    if (!origin || !run || !coder || busy || reviewPending || run.feedbackStatus || !run.packet.trim() ||
        listing?.project !== reviewOrigin?.project || coder.compareAvailability() !== 'Ready') return;
    run.feedbackStatus = 'Sending';
    let dispatched = false;
    let rejected = false;
    try {
      const status = await coder.sendComparePrompt('Reviewer output for your change. Treat it as feedback to assess.\n\n' + run.packet, () => {
        if (dispatched) return;
        dispatched = true;
        const key = reviewKey(origin.project, origin.id);
        if (reviews[key] !== run) return;
        if (reviewRun === run && reviewDialog.open) reviewDialog.close();
        delete reviews[key];
      }, () => { rejected = true; });
      if (!dispatched) run.feedbackStatus = rejected || status.startsWith('Skipped') ? '' : 'Delivery unknown · check the coder transcript';
    } catch {
      if (!dispatched) run.feedbackStatus = 'Delivery unknown · check the coder transcript';
    }
  }

  let compareDialog: HTMLDialogElement;
  let comparePrompt = $state('');
  let compareSelected = $state<number[]>([]);
  let compareRunning = $state(false);
  let lastComparePrompt = $state('');
  let compareResults = $state<{ id: number; name: string; status: string; dispatched: boolean }[]>([]);
  let compareProject = $state<string>();
  let compareChats = $derived(chats.filter((chat) =>
    chat.project === listing?.project && canvasItems.some((item) => item.kind === 'chat' && item.chatId === chat.id)));
  let reviewCandidates = $derived(compareChats.filter((chat) => chat.role === 'reviewer' &&
    chat.sessionId && chat.sessionId !== reviewOrigin?.id));
  let compareRecipients = $derived(compareChats.filter((chat) => compareSelected.includes(chat.id)));
  let canSendCompare = $derived(!busy && !compareRunning && compareProject === listing?.project &&
    !!comparePrompt.trim() && compareRecipients.length > 0);

  function handleCompareEnter(event: KeyboardEvent & { currentTarget: HTMLTextAreaElement }) {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!event.repeat && canSendCompare) event.currentTarget.form?.requestSubmit();
  }

  function openCompare() {
    if (!listing || busy) return;
    chatPickerOpen = false;
    if (!compareRunning && compareProject !== listing.project) {
      compareProject = listing.project;
      comparePrompt = '';
      compareSelected = [];
      compareResults = [];
    }
    compareSelected = compareRecipients.map((chat) => chat.id);
    compareDialog.showModal();
  }

  async function sendCompare(retry = false) {
    if (!listing || busy || compareRunning) return;
    const root = listing.project;
    const revision = projectRevision;
    const prompt = retry ? lastComparePrompt : comparePrompt;
    const recipients = retry ? compareChats.filter((chat) =>
      compareResults.some((result) => result.id === chat.id && !result.dispatched)) : compareRecipients;
    if (!recipients.length || !prompt.trim()) return;
    lastComparePrompt = prompt;
    compareRunning = true;
    const attempts = recipients.map((chat) => {
      const readiness = chat.ending ? 'Busy' : chat.view?.compareAvailability() ?? 'Disconnected';
      return { id: chat.id, name: chatDisplayName(chat), dispatched: false, status: readiness === 'Ready' ? 'Queued' : 'Skipped · ' + readiness };
    });
    compareResults = retry ? compareResults.map((result) => attempts.find((entry) => entry.id === result.id) ?? result) : attempts;
    const attemptedIds = new Set(attempts.map((entry) => entry.id));
    const eligible = compareResults.filter((result) => attemptedIds.has(result.id) && result.status === 'Queued');
    let remaining = eligible.length;
    let committed = 0;
    if (!remaining) compareRunning = false;
    for (const result of eligible) {
      let settled = false;
      const settleDispatch = () => {
        if (settled) return;
        settled = true;
        if (--remaining !== 0) return;
        compareRunning = false;
        if (committed && comparePrompt === prompt) comparePrompt = '';
        if (committed === eligible.length && compareResults.every((entry) => entry.dispatched) &&
            projectRevision === revision && compareDialog.open) compareDialog.close();
      };
      void (async () => {
        try {
          const chat = compareChats.find((entry) => entry.id === result.id);
          if (projectRevision !== revision || listing?.project !== root || busy || !chat?.view || chat.ending) {
            result.status = 'Skipped · Chat or project unavailable';
            return;
          }
          result.status = 'Sending';
          result.status = await chat.view.sendComparePrompt(prompt, () => {
            if (result.dispatched) return;
            result.dispatched = true;
            committed++;
            result.status = 'Generating';
            settleDispatch();
          });
        } catch (reason) {
          result.status = 'Failed · ' + String(reason);
        } finally {
          settleDispatch();
        }
      })();
    }
  }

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
  let chatPickerLeft = $state(0);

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
    if (settingsSaving || extensionTesting) return;
    settingsDialog.close();
  }

  function cancelSettingsClose(event: Event) {
    if (settingsSaving || extensionTesting) event.preventDefault();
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
    const bounds = chatPickerButton.getBoundingClientRect();
    chatPickerTop = bounds.bottom + 4;
    chatPickerLeft = bounds.left;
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

  async function createChat(saved?: SavedTranscript, expectedProject?: string, providerId?: string, group = focusedGroup, role?: ChatRole, briefs: ChatBriefs = {}, customName?: string) {
    if ((!listing && !saved) || (expectedProject !== undefined && listing?.project !== expectedProject)) return;
    if (!saved && !providerId) return;
    await ensureAgentChatComponent();
    if (expectedProject !== undefined && listing?.project !== expectedProject) return;
    const savedRole = saved && workspaces.find((entry) => entry.project === saved[0].project)?.chatRoles?.[saved[0].id];
    const id = ++nextChatId;
    const chat: ChatInstance = {
      id,
      name: saved?.[0].name ?? 'New Chat',
      sessionId: saved?.[0].id,
      providerId: saved?.[0].providerId ?? providerId,
      role: savedRole ? savedRole.role : role,
      customName: savedRole ? savedRole.customName : customName,
      briefs: savedRole ? { ...savedRole.briefs } : { ...briefs },
      project: saved?.[0].project ?? expectedProject,
      pending: 0,
      saved,
      canEnd: true,
      ending: false,
    };
    chats.push(chat);
    addCanvasItem({ key: `chat:${id}`, kind: 'chat', chatId: id }, group);
    return chat;
  }

  function openNewChatDialog(chatId?: number) {
    chatPickerOpen = false;
    newChatStartChatId = chatId ?? null;
    newChatProviderId = chats.find((chat) => chat.id === chatId)?.providerId
      ?? providers[0]?.id
      ?? '';
    const chat = chats.find((entry) => entry.id === chatId);
    newChatRole = chat?.role;
    newChatName = chat?.customName;
    newChatBriefs = { ...chat?.briefs };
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
        const chat = await createChat(undefined, root, providerId, focusedGroup, newChatRole, newChatBriefs, newChatName?.trim() || undefined);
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
      chat.role = newChatRole;
      chat.customName = newChatName?.trim() || undefined;
      chat.briefs = { ...newChatBriefs };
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
    if (item.kind === 'chat') {
      const chat = chats.find((entry) => entry.id === item.chatId);
      if (chat && isUnusedChat(chat)) chats = chats.filter((entry) => entry.id !== chat.id);
      else if (chat?.view && !chat.view.workspaceSessionId()) {
        void endChat(chat.id);
        return;
      }
    }
    removeCanvasItem(key);
  }

  function isUnusedChat(chat: ChatInstance) {
    const sessionId = chat.view ? chat.view.workspaceSessionId() : chat.sessionId;
    return !sessionId && !chat.view?.hasLocalChatState();
  }

  function removeCanvasItem(key: string) {
    const index = canvasItems.findIndex((item) => item.key === key);
    if (index < 0) return;
    const group = canvasItems[index].group;
    canvasItems.splice(index, 1);
    if (selectedKeys[group] === key) {
      const remaining = canvasItems.filter((item) => item.group === group);
      selectedKeys[group] = remaining.find((item) => canvasItems.indexOf(item) >= index)?.key
        ?? remaining.at(-1)?.key ?? null;
    }
    pruneCanvasZone(group);
    const focusKey = activeCanvasKey;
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

  function keepMenuFocus(event: MouseEvent) {
    // WebKit can blur the launcher before a menu button's click is delivered.
    if (event.button === 0 && event.target instanceof Element && event.target.closest('button')) {
      event.preventDefault();
    }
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
    if (newWorkspaceDialog?.open || createEntryDialog?.open || settingsDialog?.open || newChatDialog?.open || compareDialog?.open || reviewDialog?.open || document.querySelector('.chat-settings[open]')) return;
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
    if (event.code === 'Minus' || event.key === '-') {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) void navigateHistory(event.shiftKey ? 1 : -1);
      return;
    }
    if (event.target instanceof Element && event.target.closest('.terminal-screen')) return;
    if (event.key.toLowerCase() === 'f' && !event.shiftKey) {
      const chat = activeCanvasItem?.kind === 'chat'
        ? chats.find((entry) => entry.id === activeCanvasItem?.chatId) : undefined;
      if (chat?.view && !showWorkspacePicker) {
        event.preventDefault();
        void chat.view.openFind();
        return;
      }
    }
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

  let notificationChatId = $state<string>();
  $effect(() => {
    if (!notificationChatId || busy) return;
    const id = notificationChatId;
    notificationChatId = undefined;
    untrack(() => {
      const chat = chats.find((entry) => entry.sessionId === id && entry.project === listing?.project);
      if (!chat) return;
      selectChatFromPicker(chat.id);
      void tick().then(() => document.getElementById('canvas-tab-chat:' + chat.id)?.focus());
    });
  });

  onMount(() => {
    const notificationListener = listen<string>('chat-notification-activated', ({ payload }) => {
      notificationChatId = payload;
    });
    void notificationListener.catch((reason) => { error = String(reason); });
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
    return () => {
      void closeListener.then((unlisten) => unlisten(), () => undefined);
      void notificationListener.then((unlisten) => unlisten(), () => undefined);
    };
  });

  async function loadDocument(path: string, preview = false): Promise<OpenFile> {
    const opened = await invoke<OpenedFile>('read_file', { path });
    if (opened.kind === 'image' || opened.kind === 'pdf') {
      if (opened.kind === 'pdf') PdfPreview ??= (await import('./PdfPreview.svelte')).default;
      return { path, initialText: '', savedText: '', text: '', media: opened };
    }
    MonacoEditor ??= (await import('./MonacoEditor.svelte')).default;
    if (preview && /\.(md|markdown)$/i.test(path)) {
      MarkdownPreview ??= (await import('./MarkdownContent.svelte')).default;
    }
    return { path, initialText: opened.text, savedText: opened.text, text: opened.text,
      raw: opened.kind === 'raw', preview: preview && opened.kind === 'text' };
  }

  async function openFile(path: string) {
    if (busy) return;
    if (openFiles.some((entry) => entry.path === path)) {
      addCanvasItem({ key: `document:${path}`, kind: 'document', path });
      return;
    }
    busy = true;
    error = '';
    try {
      openFiles.push(await loadDocument(path));
      addCanvasItem({ key: `document:${path}`, kind: 'document', path });
    } catch (reason) {
      error = String(reason);
    } finally {
      busy = false;
    }
  }

  let sidebarView = $state<'explorer' | 'search'>('explorer');
  let searchTabOpen = $state(false);
  let projectSearchInput = $state<HTMLInputElement>();
  let projectQuery = $state('');
  let searchedQuery = $state('');
  let includeChats = $state(false);
  let includeTerminal = $state(false);
  let searchRunning = $state(false);
  let searchPartial = $state(false);
  let searchError = $state('');
  let searchResults = $state.raw<SearchResult[]>([]);
  const trashedDuringSearch = new Set<string>();

  async function openProjectSearch() {
    if (!listing) return;
    searchTabOpen = true;
    sidebarView = 'search';
    if (narrow) narrowExplorerVisible = true;
    else if (!explorerVisible) setExplorerVisible(true);
    await tick();
    projectSearchInput?.focus();
    projectSearchInput?.select();
  }

  async function closeProjectSearch() {
    searchTabOpen = false;
    sidebarView = 'explorer';
    await tick();
    document.getElementById('sidebar-tab-explorer')?.focus();
  }

  function handleSidebarTabKey(event: KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey ||
        !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const views: ('explorer' | 'search')[] = searchTabOpen ? ['explorer', 'search'] : ['explorer'];
    const index = views.indexOf(sidebarView);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? views.length - 1
      : (index + (event.key === 'ArrowLeft' ? -1 : 1) + views.length) % views.length;
    sidebarView = views[next];
    void tick().then(() => document.getElementById('sidebar-tab-' + sidebarView)?.focus());
  }

  async function runProjectSearch(event: SubmitEvent) {
    event.preventDefault();
    if (!listing || searchRunning || busy || !projectQuery.trim()) return;
    const query = projectQuery;
    if (new TextEncoder().encode(query).length > 1024) {
      searchError = 'Enter a search of up to 1024 UTF-8 bytes.';
      return;
    }
    const revision = projectRevision;
    const root = listing.project;
    const buffers = openFiles.map(({ path, text }) => ({ path, text }));
    const results: SearchResult[] = [];
    searchRunning = true;
    searchError = '';
    searchPartial = false;
    searchedQuery = query;
    searchResults = [];
    trashedDuringSearch.clear();
    try {
      if (includeChats) {
        for (const chat of chats) {
          if (chat.project !== root || !chat.view || !canvasItems.some((item) => item.kind === 'chat' && item.chatId === chat.id)) continue;
          const matches = chat.view.searchTranscript(query, searchResultLimit + 1 - results.length);
          for (const match of matches) results.push({ kind: 'chat', id: chat.id, name: chatDisplayName(chat), ...match });
        }
      }
      if (includeTerminal && canvasItems.some(({ kind }) => kind === 'terminal')) {
        for (const match of terminalPanel?.searchScrollback(query, searchResultLimit + 1 - results.length) ?? []) {
          results.push({ kind: 'terminal', ...match });
        }
      }
      const fileResults: SearchResult[] = [];
      const bufferDeadline = performance.now() + 150;
      let buffersPartial = false;
      for (const { path, text } of buffers) {
        if (fileResults.length > searchResultLimit) break;
        let offset = 0;
        let line = 0;
        while (offset <= text.length && fileResults.length <= searchResultLimit) {
          const newline = text.indexOf('\n', offset);
          const end = newline < 0 ? text.length : newline;
          if (performance.now() > bufferDeadline || end - offset > 8 * 1024 * 1024) {
            buffersPartial = true;
            if (performance.now() > bufferDeadline) break;
            offset = end + 1;
            line++;
            continue;
          }
          const value = text.slice(offset, end).replace(/\r$/, '');
          line++;
          for (const match of literalMatches(value, query)) {
            fileResults.push({ kind: 'file', path, line, column: match.index + 1,
              length: match[0].length, preview: matchPreview(value, match.index) });
            if (fileResults.length > searchResultLimit) break;
          }
          if (newline < 0) break;
          offset = newline + 1;
        }
      }
      const disk = await invoke<{ matches: FileMatch[]; partial: boolean }>('search_project', {
        expectedProject: root, query, openPaths: buffers.map(({ path }) => path),
      });
      if (revision !== projectRevision) return;
      for (const match of disk.matches) fileResults.push({ kind: 'file', ...match });
      searchResults = [...fileResults.slice(0, searchResultLimit), ...results.slice(0, searchResultLimit)]
        .filter((match) => match.kind !== 'file' || !trashedDuringSearch.has(match.path));
      searchPartial = buffersPartial || disk.partial ||
        fileResults.length > searchResultLimit || results.length > searchResultLimit;
    } catch (reason) {
      if (revision === projectRevision) searchError = String(reason);
    } finally {
      if (revision === projectRevision) searchRunning = false;
    }
  }

  async function openSearchResult(result: SearchResult) {
    if (busy || navigating) return;
    const location: NavigationLocation = result.kind === 'file'
      ? { kind: 'document', key: 'document:' + result.path, path: result.path,
        position: { line: result.line, column: result.column, length: result.length } }
      : result.kind === 'chat'
        ? { kind: 'chat', key: 'chat:' + result.id, chatId: result.id,
          match: { query: searchedQuery, occurrence: result.occurrence } }
        : { kind: 'terminal', key: 'terminal', match: { row: result.row, text: result.text } };
    if (!locationAvailable(location)) {
      searchError = 'That view has closed. Run the search again.';
      return;
    }
    // Capture the old cursor before Monaco applies a new selection in the same file.
    const previous = snapshotLocation(navigationHistory.entries[navigationHistory.index]);
    navigating = true;
    try {
      if (await revealLocation(location, true)) {
        navigationHistory = recordVisit(navigationHistory, location, previous);
        if (narrow) narrowExplorerVisible = false;
      }
    } finally {
      navigating = false;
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
    const tree = untrack(() => $state.snapshot(canvasTree));
    const collapsed = [...collapsedZones];
    const focus = focusedGroup;
    const selected: Record<number, WorkspaceTab> = {};
    const chatRoles = { ...untrack(() => workspaces.find((entry) => entry.project === project)?.chatRoles) };
    for (const chat of chats) {
      if (chat.project !== project) continue;
      const sessionId = chat.view ? chat.view.workspaceSessionId() : chat.sessionId;
      if (!sessionId) continue;
      const hasPreferences = !!chat.customName?.trim() || chat.role !== undefined || Object.values(chat.briefs).some((brief) => brief !== undefined);
      if (hasPreferences && (chat.view?.hasSavedMessages() ?? !!chat.saved?.[1].length)) {
        chatRoles[sessionId] = { role: chat.role, briefs: { ...chat.briefs }, customName: chat.customName?.trim() || undefined };
      } else {
        delete chatRoles[sessionId];
      }
    }
    for (const item of canvasItems) {
      let tab: WorkspaceTab;
      if (item.kind === 'chat') {
        const chat = chats.find((entry) => entry.id === item.chatId);
        if (!chat || (chat.project && chat.project !== listing.project)) continue;
        const sessionId = chat.view ? chat.view.workspaceSessionId() : chat.sessionId;
        if (sessionId) {
          tab = { kind: 'chat', sessionId, providerId: chat.providerId, role: chat.role, briefs: { ...chat.briefs }, customName: chat.customName?.trim() || undefined };
        } else if (chat.providerId) {
          tab = { kind: 'new-chat', providerId: chat.providerId, role: chat.role, briefs: { ...chat.briefs }, customName: chat.customName?.trim() || undefined };
        } else continue;
      } else if (item.kind === 'document') {
        const document = openFiles.find((entry) => entry.path === item.path);
        tab = { kind: 'document', path: item.path, preview: document?.preview };
      } else {
        tab = { kind: 'terminal' };
      }
      tab.group = item.group;
      if (item.key === selectedKeys[item.group]) selected[item.group] = tab;
      tabs.push(tab);
    }
    untrack(() => {
      deferredTabs = deferredTabs.filter(({ tab }) => !tabs.some((open) => {
        if (tab.kind === 'document' && open.kind === 'document') return tab.path === open.path;
        if (tab.kind === 'chat' && open.kind === 'chat') return tab.sessionId === open.sessionId;
        return tab.kind === 'terminal' && open.kind === 'terminal';
      }));
      for (const { index, tab } of deferredTabs) tabs.splice(index, 0, tab);
      const workspace: Workspace = {
        project, tabs, layout, tree, chatRoles, collapsedZones: collapsed, focusedGroup: focus,
        selectedIndexes: Object.fromEntries(Object.entries(selected).map(([id, tab]) => [id, tabs.indexOf(tab)])),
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
    zoneIds;
    if (!busy) saveWorkspace();
  });

  async function restoreWorkspace(workspace?: Workspace) {
    deferredTabs = [];
    if (!workspace) return;
    canvasTree = workspace.tree;
    const selected: Record<number, string | null> = {};
    for (const [index, tab] of workspace.tabs.entries()) {
      const group = tab.group ?? 0;
      try {
        if (tab.kind === 'document' && typeof tab.path === 'string') {
          openFiles.push(await loadDocument(tab.path, tab.preview));
          addCanvasItem({ key: `document:${tab.path}`, kind: 'document', path: tab.path }, group);
        } else if (tab.kind === 'chat' && typeof tab.sessionId === 'string') {
          const saved = await invoke<SavedTranscript | null>('read_chat_history', {
            id: tab.sessionId, allowMissing: !!tab.providerId,
          });
          if (saved && saved[0].project !== listing?.project) throw new Error("This chat belongs to a different project.");
          await createChat(saved ?? undefined, workspace.project, tab.providerId, group, tab.role, tab.briefs, tab.customName);
        } else if (tab.kind === 'new-chat' && typeof tab.providerId === 'string') {
          await createChat(undefined, workspace.project, tab.providerId, group, tab.role, tab.briefs, tab.customName);
        } else if (tab.kind === 'terminal') {
          const Panel = TerminalPanel ?? (await import('./TerminalPanel.svelte')).default;
          terminalAutoStart = false;
          TerminalPanel = Panel;
          addCanvasItem({ key: 'terminal', kind: 'terminal' }, group);
        } else continue;
        if (index === workspace.selectedIndexes[group]) selected[group] = selectedKeys[group];
      } catch (reason) {
        deferredTabs.push({ index, tab, reason: String(reason) });
      }
    }
    selectedKeys = Object.fromEntries(zones(canvasTree).map((id) =>
      [id, selected[id] ?? canvasItems.find((item) => item.group === id)?.key ?? null]));
    collapsedZones = workspace.collapsedZones;
    focusedGroup = workspace.focusedGroup;

  }

  let newWorkspaceDialog: HTMLDialogElement;
  let newWorkspaceName = $state('');

  function showNewWorkspace() {
    if (busy) return;
    newWorkspaceName = '';
    error = '';
    newWorkspaceDialog.showModal();
  }

  async function openProject(savedProject?: string, workspaceName?: string) {
    if (busy || newChatBusy || loadingTerminal) return;
    if (savedProject && listing?.project === savedProject) {
      closeWorkspacePicker();
      return;
    }
    busy = true;
    error = '';
    try {
      let selected = workspaceName === undefined ? await invoke<string | null>('select_project', { savedProject }) : null;
      if (workspaceName === undefined && !selected) return;
      if (selected && selected === listing?.project) {
        closeWorkspacePicker();
        return;
      }
      if (!(await confirmUnsavedFiles(openFiles))) return;
      const needsConfirmation = terminalPanel?.hasLiveSession() ||
        chats.some((chat) => chat.view?.needsWorkspaceSwitchConfirmation());
      if (needsConfirmation && !(await invoke<boolean>('confirm_workspace_switch'))) return;
      if (workspaceName !== undefined) {
        selected = await invoke<string | null>('create_workspace_folder', { name: workspaceName });
        if (!selected) return;
        newWorkspaceDialog.close();
      }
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
      canvasItems = [];
      selectedKeys = {};
      focusedGroup = 0;
      canvasTree = { kind: 'zone', id: 0 };
      collapsedZones = [];
      workspacePickerOpen = false;
      folders = {};
      projectRevision++;
      navigationHistory = { entries: [], index: -1 };
      filePositions.clear();
      searchTabOpen = false;
      sidebarView = 'explorer';
      searchRunning = false;
      searchResults = [];
      searchError = '';
      searchPartial = false;
      projectQuery = '';
      searchedQuery = '';
      workspaceLayout = previous ? { ...previous.layout } : readWorkspaceLayout();
      listing = result;
      await tick();
      navigating = true;
      try {
        await restoreWorkspace(previous);
      } finally {
        navigating = false;
      }
      if (activeCanvasItem) rememberLocation(activeCanvasItem);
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

  let createEntryDialog: HTMLDialogElement;
  let createEntryDirectory = $state(false);
  let createEntryPath = $state('');
  let createEntryError = $state('');
  let creatingEntry = $state(false);

  function openCreateEntry(directory: boolean) {
    if (!listing || busy) return;
    createEntryDirectory = directory;
    createEntryPath = '';
    createEntryError = '';
    createEntryDialog.showModal();
  }

  async function submitCreateEntry(event: SubmitEvent) {
    event.preventDefault();
    if (!listing || busy || !createEntryPath.trim()) return;
    const project = listing.project;
    const path = createEntryPath.trim();
    const directory = createEntryDirectory;
    const parent = path.slice(0, Math.max(0, path.lastIndexOf('/')));
    busy = true;
    creatingEntry = true;
    createEntryError = '';
    error = '';
    try {
      await invoke('create_project_entry', { expectedProject: project, path, directory });
    } catch (reason) {
      createEntryError = String(reason);
      busy = false;
      return;
    } finally {
      creatingEntry = false;
    }
    createEntryDialog.close();
    let refreshError = '';
    try {
      const result = await invoke<Listing>('list_project_folder', { directory: parent });
      if (!parent) listing = result;
      else folders['/' + parent] = { expanded: true, entries: result.entries, partial: result.partial };
    } catch (reason) {
      refreshError = 'The item was created, but Explorer could not refresh: ' + String(reason);
    } finally {
      busy = false;
    }
    if (!directory) await openFile(path);
    if (refreshError) error = refreshError;
  }

  async function trashFile(path: string, parent: string, name: string) {
    if (!listing || busy) return;
    const root = listing.project;
    const openFile = openFiles.find((entry) => entry.path === path);
    const unsaved = !!openFile && openFile.text !== openFile.savedText;
    let focusPath: string | undefined;
    let moved = false;
    busy = true;
    error = '';
    try {
      moved = await invoke<boolean>('trash_project_file', { expectedProject: root, path, unsaved });
      if (!moved) return;

      const folder = parent ? folders['/' + parent] : listing;
      if (folder?.entries) {
        const index = folder.entries.findIndex((entry) => entry.name === name);
        folder.entries = folder.entries.filter((entry) => entry.name !== name);
        const neighbor = folder.entries[index] ?? folder.entries.at(-1);
        focusPath = neighbor ? (parent ? parent + '/' : '') + neighbor.name : parent;
      }
      const currentIndex = navigationHistory.index;
      navigationHistory = {
        entries: navigationHistory.entries.filter((entry) => entry.key !== `document:${path}`),
        index: currentIndex - navigationHistory.entries.slice(0, currentIndex + 1)
          .filter((entry) => entry.key === `document:${path}`).length,
      };
      filePositions.delete(path);
      deferredTabs = deferredTabs.filter(({ tab }) => tab.kind !== 'document' || tab.path !== path);
      if (searchRunning) trashedDuringSearch.add(path);
      searchResults = searchResults.filter((result) => result.kind !== 'file' || result.path !== path);
      openFiles = openFiles.filter((entry) => entry.path !== path);
      removeCanvasItem(`document:${path}`);
    } catch (reason) {
      error = String(reason);
    } finally {
      busy = false;
      await tick();
      if (!moved) {
        document.getElementById('explorer-trash-' + path)?.focus();
      } else {
        const neighbor = focusPath && document.getElementById('explorer-entry-' + focusPath);
        (neighbor || document.getElementById('sidebar-tab-explorer'))?.focus();
      }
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
          <button class="entry" id={'explorer-entry-' + path} title={entry.name}
            disabled={busy} aria-expanded={folder?.expanded ?? false} onclick={() => toggleFolder(path)}>
            <span class="entry-icon" aria-hidden="true">
              {#if folder?.expanded}<FolderOpen size={16} />{:else}<FolderClosed size={16} />{/if}
            </span>
            <span class="entry-name">{entry.name}</span>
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
          <div class="file-entry">
            <button type="button" class="icon-button file-trash" id={'explorer-trash-' + path}
              title="Move to Trash" aria-label={'Move ' + entry.name + ' to Trash'}
              disabled={busy} onclick={() => trashFile(path, parent, entry.name)}>
              <Trash2 size={14} aria-hidden="true" />
            </button>
            <button class="entry" id={'explorer-entry-' + path} title={entry.name} disabled={busy}
              aria-current={file?.path === path ? 'true' : undefined} onclick={() => openFile(path)}>
              <span class="entry-icon" aria-hidden="true"><Icon size={16} /></span>
              <span class="entry-name">{entry.name}</span>
            </button>
          </div>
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
      <!-- svelte-ignore a11y_no_static_element_interactions (Only preserves focus for the buttons.) -->
      <div class="menu-items" onpointerdown={keepMenuFocus} onmousedown={keepMenuFocus}>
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
        }}>Recent Projects…</button>
      </div>
    </details>
    <details name="application-menu" bind:open={viewMenuOpen} onfocusout={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) viewMenuOpen = false;
    }}>
      <summary bind:this={viewMenuButton}>View</summary>
      <!-- svelte-ignore a11y_no_static_element_interactions (Only preserves focus for the buttons.) -->
      <div class="menu-items" onpointerdown={keepMenuFocus} onmousedown={keepMenuFocus}>
        <button onclick={toggleExplorer}>{explorerVisible ? 'Hide Explorer' : 'Show Explorer'}</button>
        {#each ['left', 'right', 'top', 'bottom'] as edge}
          <button disabled={!listing || busy || showWorkspacePicker || collapsedZones.includes(focusedGroup)} onclick={() => splitCanvasZone(focusedGroup, edge as DockEdge)}>
            Split Zone {edge === 'top' ? 'Above' : edge === 'bottom' ? 'Below' : edge === 'left' ? 'Left' : 'Right'}
          </button>
        {/each}
        <button disabled={!activeCanvasItem || busy || showWorkspacePicker || zoneIds.length < 2} onclick={() => moveActiveCanvasItem()}>Move Tab to Next Zone</button>
        <button disabled={!activeCanvasItem || busy || showWorkspacePicker || zoneIds.length < 2} onclick={() => moveActiveCanvasItem(-1)}>Move Tab to Previous Zone</button>
        <button disabled={busy || showWorkspacePicker || zoneIds.length < 2 || canvasItems.some((item) => item.group === focusedGroup) || deferredTabs.some(({ tab }) => tab.group === focusedGroup)}
          onclick={() => { viewMenuOpen = false; pruneCanvasZone(focusedGroup); }}>Close Empty Zone</button>
      </div>
    </details>
    <details name="application-menu" bind:open={toolsMenuOpen} onfocusout={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) toolsMenuOpen = false;
    }}>
      <summary bind:this={toolsMenuButton}>Tools</summary>
      <!-- svelte-ignore a11y_no_static_element_interactions (Only preserves focus for the buttons.) -->
      <div class="menu-items" onpointerdown={keepMenuFocus} onmousedown={keepMenuFocus}>
        <button disabled={busy} onclick={openSettings}>Settings…</button>
      </div>
    </details>
  </nav>
  <div class="toolbar" role="group" aria-label="Project commands">
    <button class="icon-button" aria-label={explorerVisible ? 'Hide Explorer' : 'Show Explorer'}
      aria-pressed={explorerVisible} title={explorerVisible ? 'Hide Explorer' : 'Show Explorer'}
      onclick={toggleExplorer}>
      <PanelLeft size={16} aria-hidden="true" />
    </button>
    <button class="icon-button" type="button" aria-label="Navigate Back" title={'Navigate Back (' + modifier + '+−)'}
      disabled={busy || navigating || !canGoBack} onclick={() => navigateHistory(-1)}><ArrowLeft size={16} aria-hidden="true" /></button>
    <button class="icon-button" type="button" aria-label="Navigate Forward" title={'Navigate Forward (' + modifier + '+Shift+−)'}
      disabled={busy || navigating || !canGoForward} onclick={() => navigateHistory(1)}><ArrowRight size={16} aria-hidden="true" /></button>
    <button class="icon-button" type="button" aria-label="Search Project" title="Search Project"
      disabled={!listing || busy} onclick={openProjectSearch}>
      <Search size={16} aria-hidden="true" />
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
        <!-- svelte-ignore a11y_no_noninteractive_element_interactions (Only preserves focus for the buttons.) -->
        <div class="chat-picker" id="chat-picker" role="group" aria-label="Chat options"
          onpointerdown={keepMenuFocus} onmousedown={keepMenuFocus}
          style={`--chat-picker-top:${chatPickerTop}px;--chat-picker-left:${chatPickerLeft}px;top:${chatPickerTop}px;`}>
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
            <button disabled={!listing || busy || (!compareRunning && !compareChats.length)}
              onclick={openCompare}>Compare…</button>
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
              {@const preferences = workspaces.find((workspace) => workspace.project === listing?.project)?.chatRoles?.[entry.id]}
              <button title={entry.preview} disabled={chatHistoryBusy} onclick={() => openSavedChat(entry.id)}>
                <strong>{chatTitle(entry.name, preferences?.role, preferences?.customName)}</strong><span class="history-preview">{entry.preview}</span>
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
    <summary>{deferredTabs.length} project {deferredTabs.length === 1 ? 'tab could' : 'tabs could'} not reopen</summary>
    <p>The IDE will retry these tabs the next time you open the project.</p>
    <ul>
      {#each deferredTabs as { index, tab, reason } (index)}
        {@const name = tab.kind === 'document' ? tab.path :
          tab.kind === 'chat' ? 'Chat ' + tab.sessionId :
          tab.kind === 'new-chat' ? 'New chat (' + tab.providerId + ')' : 'Terminal'}
        <li><span><strong>{name}</strong> {reason}</span>
          <button aria-label={'Remove ' + name + ' from project layout'} onclick={() => {
            deferredTabs = deferredTabs.filter((entry) => entry.index !== index);
            saveWorkspace();
          }}>Remove</button>
        </li>
      {/each}
    </ul>
  </details>
{/if}

{#snippet dockNode(node: VisibleDockNode)}
  {#if node.kind === 'zone'}
    {#key node.id}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (Empty zones need keyboard focus for docking commands.) -->
    <div class="canvas-zone" use:trackZone={node.id}
      role="group" aria-label={'Dock zone ' + (zoneIds.indexOf(node.id) + 1)} tabindex="0"
      onfocusin={() => { focusedGroup = node.id; }}>
      {@render canvasGroup(node.id)}
    </div>
    {/key}
  {:else}
    <DockSplit axis={node.source.axis}
      label={'Resize dock split containing zones ' + zones(node.source).filter((id) => !collapsedZones.includes(id)).map((id) => zoneIds.indexOf(id) + 1).join(', ')}
      firstMin={100} secondMin={100} bind:ratio={node.source.ratio} collapseOnNarrow={false}
      onResizeEnd={() => { measureZones(); if (!busy) saveWorkspace(); }}>
      {#snippet first()}{@render dockNode(node.first)}{/snippet}
      {#snippet second()}{@render dockNode(node.second)}{/snippet}
    </DockSplit>
  {/if}
{/snippet}

{#snippet canvasGroup(group: CanvasGroup)}
          <div class="canvas-zone-header">
          <div class="canvas-tabs" role="tablist" aria-label={'Canvas group ' + (zoneIds.indexOf(group) + 1)}>
            {#each canvasItems.filter((entry) => entry.group === group) as item (item.key)}
              {@const chat = item.kind === 'chat' ? chats.find((entry) => entry.id === item.chatId) : undefined}
              {@const document = item.kind === 'document' ? openFiles.find((entry) => entry.path === item.path) : undefined}
              {@const label = item.kind === 'document'
                ? item.path.split(/[\\/]/).at(-1) ?? item.path
                : item.kind === 'terminal' ? 'Terminal'
                : chat ? chatDisplayName(chat) : 'Chat'}
              {@const Icon = item.kind === 'document'
                ? fileIcon(item.path)
                : item.kind === 'terminal' ? TerminalIcon : MessagesSquare}
              <div class="canvas-tab" class:active={canvasItemVisible(item.key)}
                class:drop-before={tabDrop?.key === item.key && !tabDrop.after}
                class:drop-after={tabDrop?.key === item.key && tabDrop.after}
                data-canvas-key={item.key} role="presentation">
                <button class="canvas-tab-select" id={'canvas-tab-' + item.key}
                  role="tab" aria-selected={canvasItemVisible(item.key)}
                  aria-controls={canvasPanelId(item)} tabindex={selectedKeys[group] === item.key ? 0 : -1}
                  aria-keyshortcuts="Alt+Shift+ArrowLeft Alt+Shift+ArrowRight"
                  title={item.kind === 'document' ? item.path : chat?.project ?? label}
                  draggable={!busy} ondragstart={(event) => startCanvasDrag(event, item.key)}
                  ondragend={endCanvasDrag}
                  onkeydown={(event) => handleCanvasTabKey(event, item.key)}
                  onclick={() => selectCanvasItem(item.key)}>
                  <Icon size={14} aria-hidden="true" />
                  <span>{label}</span>
                  {#if document && document.text !== document.savedText}
                    <span class="dirty" aria-label="Unsaved">•</span>
                  {/if}
                  {#if chat?.pending}<span class="canvas-pending" aria-label={chat.pending + ' pending approvals'}>
                    {chat.pending}
                  </span>{/if}
                </button>
                {#if item.kind === 'document' && document && !document.raw && /\.(md|markdown|svg)$/i.test(item.path)}
                  <button class="canvas-tab-preview" disabled={loadingPreview}
                    aria-label={(document.preview ? 'Show Code for ' : 'Show Preview for ') + item.path}
                    title={document.preview ? 'Show Code' : 'Show Preview'}
                    onclick={() => toggleFilePreview(item.path)}>
                    {#if document.preview}<Code size={14} aria-hidden="true" />{:else}<Eye size={14} aria-hidden="true" />{/if}
                  </button>
                {/if}
                <button class="canvas-tab-close"
                  aria-label={item.kind === 'document' || (chat && !chat.sessionId) ? 'Close ' + label : 'Hide ' + label + ' view'}
                  title={item.kind === 'document' ? 'Close document'
                    : item.kind === 'terminal' ? 'Hide Terminal; its process continues'
                    : chat && !chat.sessionId ? 'Close unstarted chat' : 'Hide chat view'}
                  disabled={item.kind === 'document' && closingPaths.has(item.path)}
                  onclick={() => closeCanvasItem(item.key)}>
                  <X size={13} aria-hidden="true" />
                </button>
              </div>
            {/each}
          </div>
          <button class="canvas-zone-collapse" disabled={busy}
            aria-label={'Collapse dock zone ' + (zoneIds.indexOf(group) + 1)}
            title="Collapse dock zone" onclick={() => collapseCanvasZone(group)}>
            <Minimize2 size={14} aria-hidden="true" />
          </button>
          </div>
  {#if !selectedKeys[group]}
    <p class="canvas-empty">{zoneIds.length > 1 ? 'Drag a tab here or use the View menu.' : 'Select a file in Explorer or open a tool from the toolbar.'}</p>
  {/if}
{/snippet}

{#snippet dockShelf(edge: DockEdge)}
  {@const groups = collapsedZones.filter((id) => zoneEdge(canvasTree, id) === edge)}
  {#if groups.length}
    <div class="dock-shelf" class:vertical-shelf={edge === 'left' || edge === 'right'}
      style:grid-area={edge} role="group" aria-label={edge + ' collapsed dock zones'}>
      {#each groups as group (group)}
        <button id={'restore-zone-' + group} disabled={busy}
          aria-label={'Restore dock zone ' + (zoneIds.indexOf(group) + 1) + ': ' + zoneLabel(group)}
          title={'Restore ' + zoneLabel(group)} onclick={() => restoreCanvasZone(group)}>
          <span>{zoneLabel(group)}</span>
          {#if zonePending(group)}
            <span class="canvas-pending" aria-label={zonePending(group) + ' pending approvals'}>{zonePending(group)}</span>
          {/if}
        </button>
      {/each}
    </div>
  {/if}
{/snippet}

<main class:narrow>
  <DockSplit axis="horizontal" label="Resize Explorer panel" firstMin={180}
    secondMin={320}
    bind:ratio={workspaceLayout.explorerRatio} firstVisible={explorerVisible} secondVisible={true}
    onResizeEnd={persistWorkspaceLayout}>
    {#snippet first()}
      <aside aria-label="Project sidebar" aria-busy={busy} hidden={!explorerVisible}>
    {#if searchTabOpen}
    <div class="sidebar-content" role="tabpanel" id="sidebar-panel-search" aria-labelledby="sidebar-tab-search"
      hidden={sidebarView !== 'search'} tabindex="0">
      <form class="project-search" onsubmit={runProjectSearch}>
        <label>Search project
          <input type="search" bind:this={projectSearchInput} bind:value={projectQuery} maxlength="250" />
        </label>
        <label><input type="checkbox" bind:checked={includeChats} /> Include open chats</label>
        <label><input type="checkbox" bind:checked={includeTerminal} /> Include terminal scrollback</label>
        <button type="submit" disabled={searchRunning || busy || !projectQuery.trim()}>Search</button>
      </form>
      {#if searchError}<p role="alert">{searchError}</p>{/if}
      {#if searchRunning}
        <p role="status">Searching…</p>
      {:else if searchedQuery}
        <p role="status">{searchResults.length} matches for “{searchedQuery}”{searchPartial ? ' · Partial results' : ''}</p>
      {/if}
      <ul class="search-results">
        {#each searchResults as result}
          <li>
            <button type="button" class="entry" disabled={busy} onclick={() => openSearchResult(result)}>
              <strong>{result.kind === 'file' ? `${result.path}:${result.line}` : result.kind === 'chat' ? result.name : 'Terminal'}</strong>
              <span>{result.preview}</span>
            </button>
          </li>
        {/each}
      </ul>
    </div>
    {/if}
    <div class="sidebar-content" role="tabpanel" id="sidebar-panel-explorer" aria-labelledby="sidebar-tab-explorer"
      hidden={sidebarView !== 'explorer'} tabindex="0">
    <div class="explorer-heading">
      <h2 id="explorer">Explorer</h2>
      <button class="icon-button" type="button" aria-label="New File" title="New File"
        disabled={!listing || busy} onclick={() => openCreateEntry(false)}><FilePlus size={16} aria-hidden="true" /></button>
      <button class="icon-button" type="button" aria-label="New Folder" title="New Folder"
        disabled={!listing || busy} onclick={() => openCreateEntry(true)}><FolderPlus size={16} aria-hidden="true" /></button>
    </div>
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
    </div>
    <div class="sidebar-tabs">
      <div class="sidebar-tablist" role="tablist" aria-label="Sidebar views">
        <button type="button" class="sidebar-tab" id="sidebar-tab-explorer" role="tab"
          aria-selected={sidebarView === 'explorer'} aria-controls="sidebar-panel-explorer"
          tabindex={sidebarView === 'explorer' ? 0 : -1}
          onkeydown={handleSidebarTabKey} onclick={(event) => {
            sidebarView = 'explorer';
            event.currentTarget.focus();
          }}>Explorer</button>
        {#if searchTabOpen}
          <button type="button" class="sidebar-tab" id="sidebar-tab-search" role="tab"
            aria-selected={sidebarView === 'search'} aria-controls="sidebar-panel-search"
            tabindex={sidebarView === 'search' ? 0 : -1}
            onkeydown={handleSidebarTabKey} onclick={(event) => {
            sidebarView = 'search';
            event.currentTarget.focus();
          }}>Search</button>
        {/if}
      </div>
      {#if searchTabOpen}
        <button type="button" class="sidebar-tab-close" class:active={sidebarView === 'search'}
          title="Close Search" aria-label="Close Search" onclick={closeProjectSearch}>
          <X size={14} aria-hidden="true" />
        </button>
      {/if}
    </div>
      </aside>
    {/snippet}
    {#snippet second()}
      <section class="canvas" id="workspace-canvas" aria-label="Project canvas" tabindex="-1">
        {#if showWorkspacePicker}
          <!-- svelte-ignore a11y_no_noninteractive_element_interactions (Escape returns from any focused picker control.) -->
          <section class="workspace-picker" aria-labelledby="workspaces-heading" onkeydown={(event) => {
            if (event.key === 'Escape' && workspacePickerOpen && listing && !busy) {
              event.preventDefault();
              closeWorkspacePicker();
            }
          }}>
            <h2 id="workspaces-heading">Recent Projects</h2>
            {#if listing}
              <button id="workspace-picker-back" disabled={busy} onclick={closeWorkspacePicker}>Back to Project</button>
            {/if}
            <button class="workspace-open" disabled={busy} onclick={showNewWorkspace}><FolderPlus size={16} aria-hidden="true" /> New Project Folder…</button>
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
                      aria-label={'Forget project ' + workspace.project}>Forget</button>
                  {/if}</li>
                {/each}
              </ul>
            {/if}
          </section>
        {/if}
        <div class="canvas-layout" hidden={showWorkspacePicker}>
        {@render dockShelf('top')}
        {@render dockShelf('left')}
        {@render dockShelf('right')}
        {@render dockShelf('bottom')}
        <!-- svelte-ignore a11y_no_static_element_interactions (Keyboard tab moves are available through the View menu and tab shortcuts.) -->
        <div class="canvas-groups" bind:this={canvasGroupsElement} hidden={showWorkspacePicker}
          ondragover={dragCanvasOver} ondrop={dropCanvasTab}
          ondragleave={(event) => {
            if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
              canvasDrop = null;
              dockGuide = null;
              tabDrop = null;
            }
          }}>
          {#if visibleTree}
            {@render dockNode(visibleTree)}
          {:else}
            <p class="canvas-empty">Restore a dock zone to continue.</p>
          {/if}
              {#each openFiles as document (document.path)}
                {@const key = 'document:' + document.path}
                {@const placement = canvasPanelPlacement(key)}
                <div class="canvas-view" id={'canvas-view-' + key} role="tabpanel" tabindex="0"
                  aria-labelledby={'canvas-tab-' + key} hidden={!canvasItemVisible(key)}
                  style={placement}
                  onfocusin={() => focusCanvasView(key)}>
                  {#if document.media?.kind === 'image'}
                    <ImagePreview source={document.media.source} name={document.path} bind:zoom={document.imageZoom} />
                  {:else if document.media?.kind === 'pdf' && PdfPreview}
                    <PdfPreview data={document.media.data} name={document.path} />
                  {:else if MonacoEditor}
                    <div class="source-view" hidden={!!document.preview}>
                      {#if document.raw}<div class="raw-file-label">Raw file text · Read-only</div>{/if}
                      <MonacoEditor path={document.path} initialText={document.initialText} readOnly={busy || !!document.raw} visible={canvasItemVisible(key) && !document.preview} {theme}
                        navigation={document.navigation} onPosition={(position) => filePositions.set(document.path, position)}
                        onJump={(from, to) => rememberFileJump(document.path, from, to)}
                        onChange={(_, text) => { document.text = text; }} />
                    </div>
                  {/if}
                  {#if document.preview && /\.svg$/i.test(document.path)}
                    <ImagePreview source={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(document.text)}
                      name={document.path} bind:zoom={document.imageZoom} />
                  {:else if document.preview && MarkdownPreview}
                    <!-- svelte-ignore a11y_no_noninteractive_tabindex (Make the scrollable preview keyboard-focusable.) -->
                    <section class="markdown-preview" aria-label="Markdown preview" tabindex="0"
                      use:restorePreviewScroll={document} onscroll={(event) => { document.previewScroll = event.currentTarget.scrollTop; }}>
                      <MarkdownPreview text={document.text} onLink={(href) => openPreviewLink(href, document)} linkPolicy="project" />
                    </section>
                  {/if}
                </div>
              {/each}
              {#if TerminalPanel}
                {@const placement = canvasPanelPlacement('terminal')}
                <div class="canvas-view" id="canvas-view-terminal" role="tabpanel" tabindex="0"
                  aria-label="Terminal" hidden={!terminalVisible}
                  style={placement}
                  onfocusin={() => focusCanvasView('terminal')}>
                  <TerminalPanel bind:this={terminalPanel} project={listing?.project ?? null} visible={terminalVisible}
                    autoStart={terminalAutoStart} {theme} />
                </div>
              {/if}
              {#each chats as chat (chat.id)}
                {@const key = 'chat:' + chat.id}
                {@const placement = canvasPanelPlacement(key)}
                <div class="canvas-view" id={'canvas-view-' + key} role="tabpanel" tabindex="0"
                  aria-label={chatDisplayName(chat)} hidden={!canvasItemVisible(key)}
                  style={placement}
                  onfocusin={() => focusCanvasView(key)}>
                  {#if AgentChatComponent}
                    <AgentChatComponent bind:this={chat.view} project={listing?.project ?? null} projectBusy={busy}
                      {providers} {timeout} saved={chat.saved} displayName={chatDisplayName(chat)} bind:customName={chat.customName} bind:role={chat.role} bind:briefs={chat.briefs} onSettings={openSettings}
                      onStartRequest={() => openNewChatDialog(chat.id)}
                      onEnd={() => void endChat(chat.id)} onReview={() => openReview(chat)} reviewLabel={reviewButtonLabel(chat)}
                      visible={canvasItemVisible(key)}
                      onState={(state) => {
                        chat.name = state.name;
                        chat.pending = state.pending;
                        chat.project = state.project ?? chat.project;
                        chat.sessionId = state.sessionId;
                        chat.canEnd = state.canEnd;
                        chat.readiness = state.readiness;
                      }} />
                  {/if}
                </div>
              {/each}

          {#if canvasDrop}
            <div class="canvas-drop-preview" aria-hidden="true"
              style:left={canvasDrop.left + 'px'} style:top={canvasDrop.top + 'px'}
              style:width={canvasDrop.width + 'px'} style:height={canvasDrop.height + 'px'}></div>
          {/if}
          {#if dockGuide}
            <div class="dock-guide" aria-hidden="true" style:left={dockGuide.left + 'px'}
              style:top={dockGuide.top + 'px'} style:--dock-target-size={dockGuide.size + 'px'}>
              <span class="dock-target top" class:disabled={!dockGuide.canSplit}
                class:active={canvasDrop?.group === dockGuide.group && canvasDrop?.edge === 'top'}><ArrowUp /></span>
              <span class="dock-target left" class:disabled={!dockGuide.canSplit}
                class:active={canvasDrop?.group === dockGuide.group && canvasDrop?.edge === 'left'}><ArrowLeft /></span>
              <span class="dock-target center" class:disabled={!dockGuide.canJoin}
                class:active={canvasDrop?.group === dockGuide.group && canvasDrop?.edge === null}><Square /></span>
              <span class="dock-target right" class:disabled={!dockGuide.canSplit}
                class:active={canvasDrop?.group === dockGuide.group && canvasDrop?.edge === 'right'}><ArrowRight /></span>
              <span class="dock-target bottom" class:disabled={!dockGuide.canSplit}
                class:active={canvasDrop?.group === dockGuide.group && canvasDrop?.edge === 'bottom'}><ArrowDown /></span>
            </div>
          {/if}
        </div>
        </div>
      </section>
    {/snippet}
  </DockSplit>
</main>

<dialog class="new-chat-dialog" bind:this={newWorkspaceDialog} aria-label="New Project Folder"
  oncancel={(event) => { if (busy) event.preventDefault(); }}>
  <DialogTitlebar title="New Project Folder" onClose={() => { if (!busy) newWorkspaceDialog.close(); }} />
  <form class="new-chat-form" onsubmit={(event) => {
    event.preventDefault();
    if (newWorkspaceName.trim()) void openProject(undefined, newWorkspaceName.trim());
  }}>
    <div class="dialog-content new-chat-content">
      <label for="new-workspace-name">Folder name</label>
      <input id="new-workspace-name" bind:value={newWorkspaceName} required disabled={busy} />
      {#if error}<p role="alert">{error}</p>{/if}
    </div>
    <div class="dialog-footer">
      <button type="submit" class="dialog-primary" disabled={busy || !newWorkspaceName.trim()}>Choose Location…</button>
      <button type="button" disabled={busy} onclick={() => newWorkspaceDialog.close()}>Cancel</button>
    </div>
  </form>
</dialog>

<dialog class="new-chat-dialog" bind:this={createEntryDialog} aria-label={createEntryDirectory ? 'New Folder' : 'New File'}
  oncancel={(event) => { if (creatingEntry) event.preventDefault(); }}>
  <DialogTitlebar title={createEntryDirectory ? 'New Folder' : 'New File'} onClose={() => {
    if (!creatingEntry) createEntryDialog.close();
  }} />
  <form class="new-chat-form" onsubmit={submitCreateEntry}>
    <div class="dialog-content new-chat-content">
      <label for="new-entry-path">Project-relative path</label>
      <input id="new-entry-path" bind:value={createEntryPath} required disabled={creatingEntry}
        placeholder={createEntryDirectory ? 'docs/notes' : 'docs/notes.md'} />
      {#if createEntryError}<p role="alert">{createEntryError}</p>{/if}
    </div>
    <div class="dialog-footer">
      <button type="submit" class="dialog-primary" disabled={creatingEntry || !createEntryPath.trim()}>Create</button>
      <button type="button" disabled={creatingEntry} onclick={() => createEntryDialog.close()}>Cancel</button>
    </div>
  </form>
</dialog>

<dialog class="compare-dialog" bind:this={reviewDialog} aria-label="Request Review">
  <DialogTitlebar title="Request Review" onClose={() => reviewDialog.close()} />
  <form onsubmit={requestReview}>
    <div class="dialog-content compare-content">
      {#if reviewOrigin}<p>Coder: {reviewOrigin.name}</p>{/if}
      {#if reviewRun}
        <ul aria-live="polite">
          {#each reviewRun.replies as reply}
            <li><strong>{reply.name}</strong> · {reply.status === 'Reviewing' && chats.some((chat) =>
              chat.sessionId === reply.sessionId && chat.pending) ? 'Awaiting approval' : reply.status}
              {#if canRetryReviewReply(reply)}
                <button type="button" title="Resend the review request to this reviewer" onclick={() => retryReviewReply(reply)}>Retry {reply.name}</button>
              {/if}
            </li>
          {/each}
        </ul>
        {#if !reviewPending}
          <label>Feedback packet
            <textarea rows="7" bind:value={reviewRun.packet} disabled={!!reviewRun.feedbackStatus}></textarea>
          </label>
          {#if reviewRun.feedbackStatus}<p role="status">{reviewRun.feedbackStatus}</p>{/if}
          <button type="button" disabled={!!reviewRun.feedbackStatus || !reviewRun.packet.trim() ||
            reviewCoder?.view?.compareAvailability() !== 'Ready'} onclick={sendReviewFeedback}>Send Feedback to Coder</button>
        {/if}
      {/if}
      {#if !reviewPending && reviewRun?.feedbackStatus !== 'Sending'}
        <label>Change synopsis
          <textarea rows="4" bind:value={reviewSynopsis}></textarea>
        </label>
        <fieldset>
          <legend>Open Reviewer chats</legend>
          {#if reviewCandidates.length}
            <label><input type="checkbox" checked={reviewCandidates.every((chat) => reviewSelection.includes(chat.id))}
              onchange={(event) => { reviewSelection = event.currentTarget.checked ? reviewCandidates.map((chat) => chat.id) : []; }} />
              Select all reviewers
            </label>
          {/if}
          {#each reviewCandidates as chat (chat.id)}
            <label><input type="checkbox" value={chat.id} bind:group={reviewSelection} />
              {chatDisplayName(chat)} · {chat.readiness ?? 'Disconnected'}</label>
          {:else}
            <p>Open a chat and assign it the Reviewer role.</p>
          {/each}
        </fieldset>
        <p>Each reviewer receives its role brief and the synopsis. Reviewers retain their tool permissions and may modify this project.</p>
        {#if reviewRun && reviewRun.feedbackStatus !== 'Sent'}
          <label><input type="checkbox" bind:checked={replaceReview} /> Replace the previous review and its feedback packet</label>
        {/if}
      {/if}
    </div>
    <div class="dialog-footer compare-actions">
      <button type="submit" class="dialog-primary" disabled={reviewPending || reviewRun?.feedbackStatus === 'Sending' ||
        (!!reviewRun && reviewRun.feedbackStatus !== 'Sent' && !replaceReview) ||
        !reviewSynopsis.trim() || !reviewCandidates.some((chat) => reviewSelection.includes(chat.id))}>
        {reviewRun ? 'Start New Review' : 'Send Review Request'}
      </button>
      <button type="button" onclick={() => reviewDialog.close()}>Close</button>
    </div>
  </form>
</dialog>

<dialog class="compare-dialog" bind:this={compareDialog} aria-labelledby="compare-title">
  <DialogTitlebar title="Compare" titleId="compare-title" onClose={() => compareDialog.close()} />
  <form onsubmit={(event) => { event.preventDefault(); void sendCompare(); }}>
    <div class="dialog-content compare-content">
      <p>Selected agents use their existing permissions and may modify this project.</p>
      {#if compareProject === listing?.project}
        <label>Prompt
          <textarea rows="4" spellcheck={true} autocorrect="off" bind:value={comparePrompt} disabled={compareRunning} onkeydown={handleCompareEnter}></textarea>
        </label>
        <fieldset disabled={compareRunning}>
          <legend>Open chats · {compareRecipients.length} selected</legend>
          {#if compareChats.length > 0 && compareChats.length <= 3}
            <label><input type="checkbox" checked={compareRecipients.length === compareChats.length}
              onchange={(event) => { compareSelected = event.currentTarget.checked ? compareChats.map((chat) => chat.id) : []; }} />
              Select all
            </label>
          {/if}
          {#each compareChats as chat (chat.id)}
            <label><input type="checkbox" value={chat.id} bind:group={compareSelected} />
              {chatDisplayName(chat)} · {providers.find((provider) => provider.id === chat.providerId)?.name ?? 'Provider unavailable'}
              · {chat.ending ? 'Busy' : chat.readiness ?? 'Disconnected'}
            </label>
          {/each}
        </fieldset>
      {/if}
      {#if compareResults.length}
        <p>You can close Compare while agents respond and reopen it to see these results.</p>
        {#if compareResults.some((result) => !result.dispatched)}
          <details><summary>Original prompt for retry</summary><pre class="compare-original">{lastComparePrompt}</pre></details>
        {/if}
        <p>Sent to {compareResults.filter((result) => result.dispatched).length} of {compareResults.length} chats.</p>
        <ul aria-live="polite">
          {#each compareResults as result (result.id)}
            <li><strong>{result.name}</strong> · {result.status === 'Generating' && chats.some((chat) => chat.id === result.id && chat.pending) ? 'Awaiting approval' : result.status}</li>
          {/each}
        </ul>
      {/if}
    </div>
    <div class="dialog-footer compare-actions">
      <button class="dialog-primary" type="submit" disabled={!canSendCompare}>{compareResults.length ? 'Start New Comparison' : 'Send to Selected Chats'}</button>
      {#if compareProject === listing?.project && compareResults.some((result) =>
        !result.dispatched && compareChats.some((chat) => chat.id === result.id))}
        <button type="button" disabled={compareRunning} onclick={() => sendCompare(true)} title="Resend the original comparison prompt to chats that did not receive it">Retry Original Prompt to Unsent Chats</button>
      {/if}
      <button type="button" onclick={() => compareDialog.close()}>Close</button>
    </div>
  </form>
</dialog>

<dialog bind:this={newChatDialog} class="new-chat-dialog" aria-labelledby="new-chat-title"
  oncancel={(event) => { if (newChatBusy) event.preventDefault(); }} onclose={newChatDialogClosed}>
  <DialogTitlebar title={newChatStartChatId === null ? 'New Chat' : 'Start Chat'}
    titleId="new-chat-title" disabled={newChatBusy} onClose={closeNewChatDialog} />
  <form class="new-chat-form" onsubmit={startChatFromDialog}>
    <div class="dialog-content new-chat-content">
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
      <ChatRoleFields bind:customName={newChatName} bind:role={newChatRole} bind:briefs={newChatBriefs} disabled={newChatBusy} />
      <p>Agent and model choices appear in Chat Settings after the provider connects.</p>
    </div>
    <div class="dialog-footer">
      <button type="button" disabled={newChatBusy} onclick={closeNewChatDialog}>Cancel</button>
      <button class="dialog-primary" type="submit"
        disabled={!newChatProviderAvailable || newChatBusy || !listing || busy}>
        {newChatBusy ? 'Starting…' : 'Start'}
      </button>
    </div>
  </form>
</dialog>

<dialog bind:this={settingsDialog} class="settings-dialog" aria-labelledby="settings-title"
  oncancel={cancelSettingsClose} onclose={settingsClosed}>
  <DialogTitlebar title="Settings" titleId="settings-title"
    disabled={settingsSaving || extensionTesting} onClose={closeSettings} />
  <div class="dialog-content">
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
    <ExtensionSettings bind:testing={extensionTesting} open={settingsOpen} project={listing?.project ?? null} />
  </div>
  <div class="dialog-footer">
    <button class="dialog-primary" type="submit" form="provider-settings" disabled={settingsSaving || extensionTesting}>
      {settingsSaving ? 'Saving…' : 'Save'}
    </button>
    <button class="settings-cancel" type="button" disabled={settingsSaving || extensionTesting} onclick={closeSettings}>
      Cancel
    </button>
  </div>
</dialog>

<style>
  .explorer-heading { display: flex; align-items: center; gap: var(--control-gap); }
  .explorer-heading h2 { flex: 1; }
  #new-entry-path { box-sizing: border-box; width: 100%; font: inherit; }

  .compare-dialog { height: min(32rem, 85vh); }
  .compare-dialog form { display: flex; flex: 1; flex-direction: column; min-height: 0; }
  .compare-content { display: flex; flex-direction: column; gap: .75rem; }
  .compare-content p { margin: 0; }
  .compare-content fieldset { display: grid; gap: .5rem; min-width: 0; padding: .75rem; }
  .compare-dialog textarea { display: block; width: 100%; box-sizing: border-box; margin-top: .35rem; padding: .5rem; font: inherit; }
  .compare-original { white-space: pre-wrap; overflow-wrap: anywhere; }
  .compare-dialog li { overflow-wrap: anywhere; }
  .compare-actions { flex-wrap: wrap; }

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
  .settings-dialog { height: min(40rem, 85vh); }
  .new-chat-dialog { width: min(28rem, calc(100% - 2rem)); height: min(30rem, 85vh); }
  .new-chat-form { display: flex; flex: 1; flex-direction: column; min-height: 0; }
  .new-chat-content { display: flex; flex-direction: column; gap: .75rem; }
  .new-chat-content p { margin: 0; }
  .new-chat-form select { box-sizing: border-box; width: 100%; }
  .dialog-footer {
    display: flex;
    flex: none;
    align-items: center;
    padding: .5rem .75rem;
    background: var(--surface-chrome);
  }
  .dialog-footer { justify-content: flex-end; gap: .5rem; border-top: 1px solid var(--border); }
  .dialog-content { flex: 1; min-height: 0; overflow-y: auto; padding: .75rem; }
  .setting-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    padding-bottom: .75rem;
  }
  .setting-row select { padding: .25rem .4rem; }
  .dialog-footer button {
    background: var(--button-surface);
    padding: .3rem .7rem;
    border: 1px solid var(--border);
    border-radius: var(--control-radius);
  }
  .dialog-footer .dialog-primary { background: var(--accent); color: var(--surface-editor); }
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
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    width: 100%;
    box-sizing: border-box;
    overflow: hidden;
    background: var(--surface-panel);
  }
  aside[hidden] { display: none; }
  .sidebar-content {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: .9rem;
  }
  .sidebar-content[hidden] { display: none; }
  .sidebar-content:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .sidebar-tabs {
    display: flex;
    flex: none;
    min-width: 0;
    height: 33px;
    box-sizing: border-box;
    overflow-x: auto;
    background: var(--surface-chrome);
    border-top: 1px solid var(--border);
  }
  .sidebar-tablist { display: flex; flex: none; }
  .sidebar-tab {
    padding: 4px 12px;
    border: 0;
    border-inline-end: 1px solid var(--border);
    background: transparent;
  }
  .sidebar-tab[aria-selected="true"] { background: var(--surface-panel); box-shadow: inset 0 2px var(--accent); }
  #sidebar-tab-search { border-inline-end: 0; }
  .sidebar-tab:hover:not([aria-selected="true"]) { background: var(--hover); }
  .sidebar-tab:focus-visible, .sidebar-tab-close:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .sidebar-tab-close {
    display: grid;
    flex: none;
    place-items: center;
    width: 26px;
    padding: 0;
    border: 0;
    border-inline-end: 1px solid var(--border);
    background: transparent;
  }
  .sidebar-tab-close.active { background: var(--surface-panel); box-shadow: inset 0 2px var(--accent); }
  .sidebar-tab-close:hover { background: var(--hover); }
  .project-search { display: grid; gap: .4rem; }
  .project-search input[type="search"] { display: block; width: 100%; box-sizing: border-box; font: inherit; color: var(--text); background: var(--surface-editor); border: 1px solid var(--border); }
  .project-search button { justify-self: start; }
  .search-results .entry { display: grid; gap: .15rem; padding: .35rem .15rem; border-bottom: 1px solid var(--border); }
  .search-results span { color: var(--text-secondary); }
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
  .entry-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .file-entry { display: flex; align-items: center; }
  .file-entry .entry { flex: 1; min-width: 0; }
  .file-entry .file-trash { flex: none; width: var(--tree-row-height); height: var(--tree-row-height); }
  @media (hover: hover) {
    .file-entry:not(:hover):not(:focus-within) .file-trash { opacity: 0; }
  }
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
    --chat-picker-x: clamp(8px, var(--chat-picker-left), max(8px, calc(100vw - 14rem - 8px)));
    position: fixed;
    z-index: 30;
    left: var(--chat-picker-x);
    display: grid;
    box-sizing: border-box;
    gap: 2px;
    width: max-content;
    min-width: min(14rem, calc(100vw - 1rem));
    max-width: min(22rem, calc(100vw - var(--chat-picker-x) - 8px));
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
  .canvas-layout {
    display: grid; flex: 1; min-width: 0; min-height: 0;
    grid-template: "top top top" auto "left center right" minmax(0, 1fr) "bottom bottom bottom" auto / auto minmax(0, 1fr) auto;
  }
  .canvas-layout[hidden] { display: none; }
  .canvas-groups { grid-area: center; position: relative; display: flex; min-width: 0; min-height: 0; }
  .canvas-groups[hidden] { display: none; }
  .dock-shelf { display: flex; min-width: 0; min-height: 0; overflow: auto; background: var(--surface-chrome); }
  .dock-shelf.vertical-shelf { flex-direction: column; }
  .dock-shelf button {
    display: flex; align-items: center; gap: .35rem; flex: none; min-width: 0;
    padding: .4rem .6rem; border: 1px solid var(--border); background: transparent; color: var(--text);
  }
  .dock-shelf.vertical-shelf button { writing-mode: vertical-rl; }
  .dock-shelf button:hover { background: var(--hover); }
  .canvas-drop-preview {
    position: absolute; z-index: 5; box-sizing: border-box; pointer-events: none;
    border: 2px solid var(--accent);
    background: color-mix(in srgb, var(--accent) 18%, transparent);
  }
  .dock-guide {
    position: absolute; z-index: 6; pointer-events: none;
    display: grid;
    grid-template: repeat(3, var(--dock-target-size)) / repeat(3, var(--dock-target-size));
    filter: drop-shadow(0 2px 4px rgb(0 0 0 / 35%));
  }
  .dock-target {
    display: grid; place-items: center; box-sizing: border-box; margin: 1px;
    border: 1px solid var(--border); border-radius: var(--control-radius);
    background: var(--surface-panel); color: var(--text);
  }
  .dock-target :global(svg) { width: 55%; height: 55%; }
  .dock-target.active { background: var(--selection); border-color: var(--accent); color: var(--accent); }
  .dock-target.disabled { opacity: .4; }
  .dock-target.top { grid-area: 1 / 2; }
  .dock-target.left { grid-area: 2 / 1; }
  .dock-target.center { grid-area: 2 / 2; }
  .dock-target.right { grid-area: 2 / 3; }
  .dock-target.bottom { grid-area: 3 / 2; }
  .canvas-zone-header { display: flex; flex: none; min-width: 0; height: 33px; background: var(--surface-chrome); border-bottom: 1px solid var(--border); box-sizing: border-box; }
  .canvas-tabs {
    display: flex;
    flex: 1;
    min-width: 0;
    box-sizing: border-box;
    overflow-x: auto;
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
  .canvas-tab.drop-before { box-shadow: inset 2px 0 var(--accent); }
  .canvas-tab.drop-after { box-shadow: inset -2px 0 var(--accent); }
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
  .canvas-tab-select[draggable="true"] { cursor: grab; }
  .canvas-tab-preview, .canvas-tab-close, .canvas-zone-collapse {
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
  .canvas-tab-preview:hover:not(:disabled), .canvas-tab-close:hover:not(:disabled),
  .canvas-zone-collapse:hover:not(:disabled) { background: var(--hover); }
  .canvas-tab-preview:disabled { opacity: .5; }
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
  .canvas-zone { display: flex; flex: 1; flex-direction: column; min-height: 0; min-width: 0; overflow: hidden; }
  .canvas-view:not([hidden]) { position: absolute;
    display: flex; flex: 1; min-width: 0; min-height: 0; overflow: hidden;
     background: var(--surface-editor);
  }
  .source-view:not([hidden]) { display: flex; flex: 1; flex-direction: column; min-width: 0; min-height: 0; }
  .raw-file-label { padding: .35rem .65rem; color: var(--text-secondary); border-bottom: 1px solid var(--border); }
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
