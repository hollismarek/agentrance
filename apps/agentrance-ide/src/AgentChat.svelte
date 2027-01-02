<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import { isAttachableImage, MAX_FILE, MAX_FILES, MAX_TOTAL, readAttachment, type Attachment } from '@agentrance/attachments';
  import { Channel, invoke } from '@tauri-apps/api/core';
  import { providerInitials, resolveProviderIcon, type Provider } from '@agentrance/providers';
  import { Bookmark, Bot, ChevronDown, ChevronUp, ArrowDownToLine, Code, CodeXml, Octagon, Paperclip, Search, Send, Sparkles, Terminal, X } from '@lucide/svelte';
  import { literalMatches, matchPreview, searchResultLimit } from './search';
  import { defaultRoleBriefs, type ChatBriefs, type ChatRole } from './workspaces';
  import ChatRoleFields from './ChatRoleFields.svelte';
  import DialogTitlebar from './DialogTitlebar.svelte';
  import MarkdownContent from './MarkdownContent.svelte';
  import PermissionDetails from './PermissionDetails.svelte';

  type Permission = {
    request: string | number;
    params: {
      toolCall?: unknown;
      options?: { optionId: string; name: string }[];
    };
  };
  type Selection = { current: string | null; choices: { id: string; name: string }[] };
  type AgentState = { revision: number; selection: Selection | null; model: Selection | null };
  type ChatEvent = { kind: 'delta'; data: string }
    | { kind: 'permission'; data: Permission }
    | { kind: 'permission_resolved'; data: Pick<Permission, 'request'> }
    | { kind: 'permissions_cleared' }
    | { kind: 'agent_state'; data: AgentState }
    | { kind: 'selection_error'; data: string }
    | { kind: 'history_error'; data: string }
    | { kind: 'disconnected' };
  type Turn = { role: 'user' | 'assistant'; text: string; eventId?: number; bookmarked?: boolean };
  type SavedChat = { id: string; name: string; providerId: string; project: string };
  type SavedTranscript = [SavedChat, Turn[]];

  let { project, projectBusy, providers, timeout, visible, saved, displayName, customName = $bindable(), role = $bindable(), briefs = $bindable({}), onSettings, onStartRequest, onEnd, onReview, reviewLabel, onState }: {
    project: string | null;
    projectBusy: boolean;
    providers: Provider[];
    timeout: number;
    visible: boolean;
    saved?: SavedTranscript;
    role?: ChatRole;
    briefs?: ChatBriefs;
    displayName: string;
    customName?: string;
    onSettings: () => void;
    onStartRequest: () => void;
    onEnd: () => void;
    onReview: () => void;
    reviewLabel: string;
    onState: (state: {
      name: string;
      pending: number;
      project?: string;
      sessionId?: string;
      canEnd: boolean;
      readiness: string;
    }) => void;
  } = $props();

  let session = $state<SavedChat>();
  let sessionProvider = $derived(providers.find((entry) => entry.id === session?.providerId));
  let icon = $derived(sessionProvider ? resolveProviderIcon(sessionProvider) : 'generic');
  let turns = $state<Turn[]>([]);
  let permissions = $state<Permission[]>([]);
  let deciding = $state<string | number | null>(null);
  let draft = $state('');
  let attachments = $state.raw<Attachment[]>([]);
  let attachmentInput = $state<HTMLInputElement>();
  let attachmentError = $state('');
  let readingAttachments = $state(false);
  let error = $state('');
  let connecting = $state(false);
  let sending = $state(false);
  let closing = $state(false);
  let cancelling = $state(false);
  let connected = $state(false);
  let previousResponseActive = $state(false);
  let connectionEvents: Channel<ChatEvent> | undefined;
  let memoryReading = $state('');
  let readingMemory = $state(false);
  let memoryGeneration = 0;
  function resetMemory() {
    memoryGeneration++;
    memoryReading = '';
    readingMemory = false;
  }
  async function readProviderMemory() {
    const id = session?.id;
    if (!id) return;
    const generation = memoryGeneration;
    readingMemory = true;
    try {
      const sample = await invoke<{
        pssKiB: number; swapPssKiB: number; sampledProcesses: number; observedProcesses: number;
      } | null>('chat_process_memory', { id });
      if (generation !== memoryGeneration) return;
      memoryReading = sample?.sampledProcesses
        ? `${(sample.pssKiB / 1024).toFixed(1)} MiB PSS · ${(sample.swapPssKiB / 1024).toFixed(1)} MiB proportional swap · ${sample.sampledProcesses}/${sample.observedProcesses} processes · ${new Date().toLocaleTimeString()}`
        : 'Provider memory is unavailable. Sampling requires access to Linux process metrics.';
    } catch (error) {
      if (generation === memoryGeneration) memoryReading = String(error);
    } finally {
      if (generation === memoryGeneration) readingMemory = false;
    }
  }
  let agentState = $state<AgentState>();
  let changingSelection = $state(false);
  let selectionWarning = $state('');
  let historyError = $state('');
  let transcript: HTMLDivElement;
  let transcriptScroll: number | undefined;
  let chatSettings: HTMLDialogElement;
  let savingBookmark = $state(false);
  let navigationAnchor: { element: HTMLElement; top: number; selector: string } | undefined;
  let hasPrompts = $derived(turns.some((turn) => turn.role === 'user'));
  let hasBookmarks = $derived(turns.some((turn) => turn.bookmarked));

  function scrollTranscriptTo(top: number) {
    transcript.scrollTop = top;
    transcriptScroll = transcript.scrollTop;
  }

  function navigateTranscript(selector: string, step: -1 | 1, wrap = false) {
    const entries = Array.from(transcript.querySelectorAll<HTMLElement>(selector));
    if (!entries.length) return;
    const current = transcript.scrollTop;
    const top = transcript.getBoundingClientRect().top + transcript.clientTop;
    const offsets = entries.map((entry) => current + entry.getBoundingClientRect().top - top);
    const anchor = navigationAnchor;
    const at = anchor?.selector === selector && Math.abs(anchor.top - current) < 2
      ? entries.indexOf(anchor.element) : -1;
    let index = at >= 0 ? at + step : step > 0
      ? offsets.findIndex((offset) => offset > current + 2)
      : offsets.reduce((last, offset, index) => offset < current - 2 ? index : last, -1);
    if (wrap && (index < 0 || index >= entries.length)) index = step > 0 ? 0 : entries.length - 1;
    if (index < 0 || index >= entries.length) return;
    scrollTranscriptTo(offsets[index]);
    navigationAnchor = { element: entries[index], top: transcript.scrollTop, selector };
  }

  let findOpen = $state(false);
  let findQuery = $state('');
  let findInput = $state<HTMLInputElement>();
  let findButton = $state<HTMLButtonElement>();
  let findIndex = $state(-1);
  let findCount = $state(0);
  let highlightedTurn: HTMLElement | undefined;
  let currentHighlight: Highlight | undefined;

  function clearFindHighlight() {
    highlightedTurn?.classList.remove('find-current');
    highlightedTurn = undefined;
    if (currentHighlight && CSS.highlights?.get('agentrance-chat-find') === currentHighlight) {
      CSS.highlights.delete('agentrance-chat-find');
    }
    currentHighlight = undefined;
  }

  onDestroy(clearFindHighlight);

  function* transcriptMatches(query: string, limit: number) {
    if (!transcript || !query.trim() || limit <= 0) return;
    let count = 0;
    for (const body of transcript.querySelectorAll<HTMLElement>('.turn-text')) {
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT, {
        acceptNode: (node) => node.parentElement?.closest('button')
          ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
      });
      while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        for (const match of literalMatches(node.data, query)) {
          yield { node, index: match.index, length: match[0].length };
          if (++count >= limit) return;
        }
      }
    }
  }

  export function searchTranscript(query: string, limit: number) {
    return Array.from(transcriptMatches(query, limit), ({ node, index }, occurrence) =>
      ({ occurrence, preview: matchPreview(node.data, index) }));
  }

  export async function openFind() {
    findOpen = true;
    await tick();
    findInput?.focus();
    findInput?.select();
  }

  function closeFind() {
    findOpen = false;
    clearFindHighlight();
    findButton?.focus();
  }

  function showFindMatch(query: string, occurrence: number, wrap = false) {
    const matches = Array.from(transcriptMatches(query, searchResultLimit + 1));
    findCount = matches.length;
    findIndex = matches.length && wrap ? (occurrence + matches.length) % matches.length
      : occurrence < matches.length ? occurrence : -1;
    clearFindHighlight();
    const match = matches[findIndex];
    if (!match) return;

    const range = document.createRange();
    range.setStart(match.node, match.index);
    range.setEnd(match.node, match.index + match.length);
    if (typeof Highlight !== 'undefined' && CSS.highlights) {
      currentHighlight = new Highlight(range);
      CSS.highlights.set('agentrance-chat-find', currentHighlight);
    }
    highlightedTurn = match.node.parentElement?.closest('article') ?? undefined;
    highlightedTurn?.classList.add('find-current');
    const bounds = range.getBoundingClientRect();
    const viewport = transcript.getBoundingClientRect();
    if (bounds.top < viewport.top || bounds.bottom > viewport.bottom) {
      scrollTranscriptTo(transcript.scrollTop + bounds.top - viewport.top - transcript.clientHeight / 3);
    }
    if (highlightedTurn) {
      navigationAnchor = { element: highlightedTurn, top: transcript.scrollTop, selector: '.find-current' };
    }
  }

  export function revealTranscriptMatch(query: string, occurrence: number) {
    findQuery = query;
    findOpen = true;
    void tick().then(() => {
      showFindMatch(query, occurrence);
      findInput?.focus();
    });
  }

  async function toggleBookmark(turn: Turn) {
    if (!session || turn.eventId == null || savingBookmark) return;
    savingBookmark = true;
    try {
      const bookmarked = !turn.bookmarked;
      await invoke('set_chat_bookmark', { id: session.id, eventId: turn.eventId, bookmarked });
      turn.bookmarked = bookmarked;
    } catch (reason) {
      error = String(reason);
    } finally {
      savingBookmark = false;
    }
  }

  // The saved transcript is supplied once when this tab opens.
  function loadInitialTranscript(initial: SavedTranscript | undefined) {
    if (!initial) return;
    session = { ...initial[0] };
    for (const turn of initial[1]) turns.push({ ...turn });
  }
  const providerMarks = { copilot: Bot, codex: CodeXml, gemini: Sparkles, opencode: Code, terminal: Terminal };

  loadInitialTranscript(untrack(() => saved));
  $effect(() => onState({
    name: session?.name ?? 'New Chat', pending: permissions.length,
    project: session?.project, sessionId: session?.id,
    canEnd: !closing && !changingSelection, readiness: compareAvailability(),
  }));

  $effect(() => {
    if (visible && transcript && transcriptScroll !== undefined) {
      transcript.scrollTop = transcriptScroll;
    }
  });

  $effect.pre(() => {
    turns.at(-1)?.text;
    untrack(() => {
      if (!visible || !transcript?.clientHeight ||
          (navigationAnchor && Math.abs(navigationAnchor.top - transcript.scrollTop) < 2) ||
          transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight >= 48) return;
      const top = transcript.scrollTop;
      requestAnimationFrame(() => {
        if (visible && transcript?.clientHeight && Math.abs(transcript.scrollTop - top) < 2) {
          scrollTranscriptTo(transcript.scrollHeight);
        }
      });
    });
  });

  export function startWithProvider(providerId: string, expectedProject: string): string | null {
    const selectedProvider = providers.find((entry) => entry.id === providerId);
    if (projectBusy) return 'The project is busy. Try again when the current operation finishes.';
    if (!project || project !== expectedProject) return 'The project changed. Choose a provider and try again.';
    if (!selectedProvider) return 'The selected provider is no longer available.';
    if (session || closing) return 'This chat is not ready to start.';
    session = { id: crypto.randomUUID(), name: selectedProvider.name, project, providerId: selectedProvider.id };
    void connect(false);
    return null;
  }

  async function connect(resume: boolean) {
    if (!session || projectBusy || session.project !== project || connecting || closing || connected) return;
    const { id, providerId } = session;
    resetMemory();
    connecting = true;
    error = '';
    permissions = [];
    agentState = undefined;
    selectionWarning = '';
    const events = new Channel<ChatEvent>();
    connectionEvents = events;
    let disconnected = false;
    let opened = false;
    events.onmessage = (event) => {
      if (session?.id !== id || connectionEvents !== events) return;
      if (event.kind === 'delta') {
        const last = turns.at(-1);
        if (last?.role === 'assistant') last.text += event.data;
        else turns.push({ role: 'assistant', text: event.data });
      } else if (event.kind === 'permission') {
        permissions.push(event.data);
      } else if (event.kind === 'permission_resolved') {
        const request = event.data.request;
        permissions = permissions.filter((permission) => permission.request !== request);
      } else if (event.kind === 'permissions_cleared') {
        permissions = [];
      } else if (event.kind === 'agent_state') {
        applyAgentState(event.data);
      } else if (event.kind === 'selection_error') {
        selectionWarning = 'Could not save agent or model preferences: ' + event.data;
      } else if (event.kind === 'history_error') {
        historyError = 'Could not save part of this transcript: ' + event.data;
      } else if (event.kind === 'disconnected') {
        disconnected = true;
        resetMemory();
        connected = false;
        permissions = [];
        error = 'Provider disconnected.';
      }
    };
    try {
      const result = await invoke<{ state: AgentState; warnings: string[] }>(
        'open_chat', { id, providerId, expectedProject: project, events, resume },
      );
      opened = true;
      if (session?.id !== id || connectionEvents !== events) return;
      applyAgentState(result.state);
      if (result.warnings.length) selectionWarning = result.warnings.join(' ');
      connected = !disconnected;
      previousResponseActive = false;
    } catch (reason) {
      if (session?.id !== id || connectionEvents !== events) return;
      if (opened) {
        await invoke('close_chat', { id }).catch(() => {});
      }
      error = String(reason);
      if (error.startsWith('This chat still has an active response.')) previousResponseActive = true;
      permissions = [];
      if (!resume) session = undefined;
    } finally {
      connecting = false;
    }
  }

  async function stopPreviousResponseAndReconnect() {
    if (!session || connected || connecting || closing || projectBusy) return;
    const { id } = session;
    closing = true;
    let stopped = false;
    try {
      if (!await invoke<boolean>('confirm_chat_close', { reconnecting: true })) return;
      await invoke('close_chat', { id });
      previousResponseActive = false;
      stopped = session?.id === id;
    } catch (reason) {
      error = String(reason);
    } finally {
      closing = false;
    }
    if (stopped) await connect(true);
  }

  function applyAgentState(next: AgentState) {
    if (!agentState || next.revision >= agentState.revision) agentState = next;
  }

  async function changeSelection(control: HTMLSelectElement, selection: Selection, model: boolean) {
    const choice = control.value;
    control.value = selection.current ?? '';
    if (!session || !connected || sending || closing || changingSelection || choice === selection.current) return;
    changingSelection = true;
    selectionWarning = '';
    try {
      await invoke('set_chat_selection', { id: session.id, choice, model });
    } catch (reason) {
      selectionWarning = String(reason);
    } finally {
      changingSelection = false;
    }
  }

  function handleComposerKeydown(event: KeyboardEvent & { currentTarget: HTMLTextAreaElement }) {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!event.repeat) event.currentTarget.form?.requestSubmit();
  }

  export function workspaceSessionId() {
    return session?.id;
  }

  export function hasSavedMessages() {
    return turns.some((turn) => turn.eventId != null);
  }

  export function compareAvailability() {
    if (connecting) return 'Connecting';
    if (!session || !connected) return 'Disconnected';
    return sending || closing || changingSelection || projectBusy || readingAttachments ? 'Busy' : 'Ready';
  }

  async function addAttachments(files: File[]) {
    if (!files.length || compareAvailability() !== 'Ready') return;
    attachmentError = '';
    const total = [...attachments, ...files].reduce((size, file) => size + file.size, 0);
    if (attachments.length + files.length > MAX_FILES || total > MAX_TOTAL) {
      attachmentError = 'Attach up to 8 files totaling at most 15 MiB.';
      return;
    }
    const oversized = files.find((file) => file.size > MAX_FILE);
    if (oversized) {
      attachmentError = oversized.name + ' exceeds 5 MiB.';
      return;
    }
    const id = session?.id;
    readingAttachments = true;
    try {
      const added = await Promise.all(files.map(readAttachment));
      if (session?.id === id && !closing) attachments = [...attachments, ...added];
    } catch (reason) {
      if (session?.id === id) attachmentError = String(reason);
    } finally {
      readingAttachments = false;
    }
  }

  function pickAttachments(event: Event & { currentTarget: HTMLInputElement }) {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    void addAttachments(files);
  }

  function pasteAttachments(event: ClipboardEvent) {
    const clipboard = event.clipboardData;
    if (!clipboard || !connected) return;
    const files = Array.from(clipboard.files);
    if (!files.length) {
      for (const item of Array.from(clipboard.items ?? [])) {
        if (item.kind !== 'file') continue;
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    if (!files.length) return;
    if (compareAvailability() !== 'Ready') {
      attachmentError = 'Wait until the chat is ready, then paste the attachments again.';
      return;
    }
    if (!clipboard.getData('text/plain')) event.preventDefault();
    void addAttachments(files);
  }

  async function send(event: SubmitEvent) {
    event.preventDefault();
    if ((!draft.trim() && !attachments.length) || compareAvailability() !== 'Ready') return;
    const text = draft;
    const files = attachments;
    draft = '';
    attachments = [];
    attachmentError = '';
    await sendPrompt(text, true, undefined, undefined, () => { attachments = files; }, files);
  }

  let brief = $derived(role ? briefs[role] ?? defaultRoleBriefs[role] : '');

  async function sendRoleBrief() {
    if (role && brief.trim() && compareAvailability() === 'Ready') {
      await sendPrompt(brief, false, () => {
        if (chatSettings.open) chatSettings.close();
      });
    }
  }

  export async function sendComparePrompt(text: string, onDispatched: () => void, onRejected?: () => void) {
    return sendPrompt(text, false, onDispatched, undefined, onRejected);
  }

  export async function sendReviewPrompt(text: string, onDispatched?: () => void) {
    const id = session?.id;
    let reply = '';
    let promptEventId: number | undefined;
    const status = await sendPrompt(text, false, onDispatched, (response, eventId) => {
      reply = response;
      promptEventId = eventId;
    });
    if (id && promptEventId != null) {
      try {
        const savedReply = await invoke<string>('read_chat_reply', { id, eventId: promptEventId });
        if (savedReply) reply = savedReply;
      } catch {
        // The current transcript is still available when history cannot be read.
      }
    }
    return { status, text: reply };
  }

  async function sendPrompt(text: string, restoreDraft: boolean, onDispatched?: () => void, onReply?: (text: string, eventId?: number) => void, onRejected?: () => void, files: Attachment[] = []) {
    const availability = compareAvailability();
    if (availability !== 'Ready' || !session) return 'Skipped · ' + availability;
    const { id } = session;
    const pendingIndex = turns.length;
    sending = true;
    error = '';
    navigationAnchor = undefined;
    const promptText = [text, ...files.map((file) => 'Attachment: ' + file.name)].filter(Boolean).join('\n');
    turns.push({ role: 'user', text: promptText });
    void tick().then(() => {
      if (session?.id === id && visible && transcript) {
        scrollTranscriptTo(transcript.scrollHeight);
      }
    });
    const savedPrompt = new Channel<number>();
    savedPrompt.onmessage = (eventId) => {
      if (session?.id === id && turns[pendingIndex]?.role === 'user') turns[pendingIndex].eventId = eventId;
      onDispatched?.();
    };
    try {
      const { eventId, stopReason } = await invoke<{ eventId: number | null; stopReason?: string | null }>(
        'prompt_chat', { id, text, attachments: files, timeoutMinutes: timeout, saved: savedPrompt },
      );
      if (session?.id === id && eventId != null) turns[pendingIndex].eventId = eventId;
      onDispatched?.();
      if (stopReason === 'cancelled') return 'Cancelled';
      if (stopReason && stopReason !== 'end_turn') return 'Stopped · ' + stopReason.replaceAll('_', ' ');
      return 'Completed';
    } catch (reason) {
      if (session?.id === id) {
        if (reason && typeof reason === 'object' && 'message' in reason &&
            typeof reason.message === 'string') {
          error = reason.message;
          if ('eventId' in reason && typeof reason.eventId === 'number') turns[pendingIndex].eventId = reason.eventId;
          if ('dispatched' in reason && reason.dispatched === true) onDispatched?.();
          if ('dispatched' in reason && reason.dispatched === false) {
            onRejected?.();
            turns.splice(pendingIndex, 1);
            if (restoreDraft && text) draft = draft ? text + '\n\n' + draft : text;
          }
        } else {
          error = String(reason);
        }
      }
      return 'Failed · ' + (reason && typeof reason === 'object' && 'message' in reason ? String(reason.message) : String(reason));
    } finally {
      if (session?.id === id) {
        if (onReply && turns[pendingIndex]?.role === 'user') {
          onReply(turns.slice(pendingIndex + 1).filter((turn) => turn.role === 'assistant')
            .map((turn) => turn.text).join('\n\n'), turns[pendingIndex].eventId);
        }
        sending = false;
        cancelling = false;
      }
    }
  }

  async function cancel() {
    if (!session || cancelling) return;
    const { id } = session;
    cancelling = true;
    try { await invoke('cancel_chat', { id }); }
    catch (reason) {
      if (session?.id === id) {
        cancelling = false;
        error = String(reason);
      }
    }
  }

  export function needsWorkspaceSwitchConfirmation(): boolean {
    return connected || connecting || hasLocalChatState();
  }

  export function hasLocalChatState(): boolean {
    return (!session && (!!customName?.trim() || role !== undefined || Object.values(briefs).some((text) => text !== undefined))) || previousResponseActive || sending || readingAttachments || attachments.length > 0 || draft.trim().length > 0 || permissions.length > 0 || !!historyError;
  }

  export async function requestClose(): Promise<'closed' | 'cancelled' | 'busy' | { error: string }> {
    if (closing || changingSelection) return 'busy';
    closing = true;
    try {
      if (hasLocalChatState() &&
          !(await invoke<boolean>('confirm_chat_close'))) return 'cancelled';
      if (session) {
        await invoke('close_chat', { id: session.id });
        session = undefined;
      }
      return 'closed';
    } catch (reason) {
      error = String(reason);
      return { error: error };
    } finally {
      closing = false;
    }
  }

  async function decide(request: Permission['request'], option: string | null) {
    if (!session || deciding !== null || closing) return;
    const { id } = session;
    deciding = request;
    try {
      await invoke('decide_chat_permission', { id, request, option });
    } catch (reason) {
      if (session?.id === id) error = String(reason);
    } finally {
      if (session?.id === id) deciding = null;
    }
  }

  function openLink(href: string) {
    void invoke('open_chat_link', { href }).catch((reason) => { error = String(reason); });
  }
</script>

<section class="agent-chat" aria-label={session?.name ?? 'New chat'} hidden={!visible}>
  {#if session}
    {@const Mark = icon === 'kiro' || icon === 'generic' ? null : providerMarks[icon]}
    <div class="session" title={session.project}>
      <span class="provider-mark" aria-hidden="true">
        {#if Mark}<Mark size={14} />{:else}{icon === 'kiro' ? 'K' : providerInitials(session.name)}{/if}
      </span>
      <span class="session-info">
        {displayName} · {session.project} · {connecting ? 'Connecting…' : connected ? 'Connected' : 'History'}
      </span>
      {#if connected}
        <button type="button" disabled={readingMemory || closing} onclick={readProviderMemory}>Sample memory</button>
      {/if}
      {#if role === 'coder'}
        <button type="button" disabled={projectBusy || closing} onclick={onReview}>{reviewLabel}</button>
      {/if}
      <button type="button" disabled={closing} onclick={() => chatSettings.showModal()}>Chat Settings…</button>
      <button class="end-chat" type="button" disabled={closing || changingSelection} onclick={onEnd}>
        End Chat
      </button>
    </div>
    {#if connected && memoryReading}<p role="status">{memoryReading}</p>{/if}
  {:else}
    <div class="session setup">
      {#if providers.length}
        <span>Choose a provider to start a chat.</span>
        <button type="button" disabled={!project || projectBusy || closing} onclick={onStartRequest}>
          Choose Provider…
        </button>
      {:else}
        <button onclick={onSettings}>Configure Providers…</button>
      {/if}
      <button type="button" disabled={closing} onclick={() => chatSettings.showModal()}>Chat Settings…</button>
    </div>
  {/if}
  <dialog class="chat-settings" bind:this={chatSettings} aria-label="Chat Settings">
    <DialogTitlebar title="Chat Settings" onClose={() => chatSettings.close()} />
    <div class="chat-settings-body">
      <ChatRoleFields bind:customName bind:role bind:briefs disabled={projectBusy || closing} />
      {#if connected && agentState}
        <div class="selections">
          {@render selectionControl('Agent', agentState.selection, false)}
          {@render selectionControl('Model', agentState.model, true)}
        </div>
      {:else}
        <p>Agent and model choices are available after the provider connects.</p>
      {/if}
      {#if selectionWarning}<p class="error" role="alert">{selectionWarning}</p>{/if}
      {#if error}<p class="error" role="alert">{error}</p>{/if}
    </div>
    <div class="chat-settings-actions">
      {#if role}
        <button type="button" disabled={compareAvailability() !== 'Ready' || !brief.trim()} onclick={sendRoleBrief}>Send Role Brief</button>
      {/if}
      <button type="button" onclick={() => chatSettings.close()}>Done</button>
    </div>
  </dialog>
  {#if selectionWarning}<p class="error" role="alert">{selectionWarning}</p>{/if}
  {#if historyError}<p class="error" role="alert">{historyError}</p>{/if}
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  {#if session}
    <div class="transcript-nav" role="group" aria-label="Transcript navigation">
      <button class="icon-action" title="Previous prompt" aria-label="Previous prompt" disabled={!hasPrompts}
        onclick={() => navigateTranscript('[data-prompt]', -1)}><ChevronUp size={16} /></button>
      <button class="icon-action" title="Next prompt" aria-label="Next prompt" disabled={!hasPrompts}
        onclick={() => navigateTranscript('[data-prompt]', 1)}><ChevronDown size={16} /></button>
      <button class="icon-action" title="Jump to latest" aria-label="Jump to latest"
        onclick={() => { navigationAnchor = undefined; scrollTranscriptTo(transcript.scrollHeight); }}><ArrowDownToLine size={16} /></button>
      <button class="icon-action" title="Previous bookmark" aria-label="Previous bookmark" disabled={!hasBookmarks}
        onclick={() => navigateTranscript('[data-bookmarked]', -1, true)}><Bookmark size={14} /><ChevronUp size={12} /></button>
      <button class="icon-action" title="Next bookmark" aria-label="Next bookmark" disabled={!hasBookmarks}
        onclick={() => navigateTranscript('[data-bookmarked]', 1, true)}><Bookmark size={14} /><ChevronDown size={12} /></button>
      <button class="icon-action" bind:this={findButton} type="button" title="Find in chat"
        aria-label="Find in chat" aria-expanded={findOpen} onclick={openFind}><Search size={16} /></button>
    </div>
  {/if}
  {#if findOpen}
    <div class="transcript-find" role="search" aria-label="Find in chat">
      <input bind:this={findInput} aria-label="Find in chat" placeholder="Find in chat" maxlength="250"
        bind:value={findQuery} oninput={(event) => showFindMatch(event.currentTarget.value, 0)}
        onkeydown={(event) => {
          if (event.isComposing) return;
          if (event.key === 'Escape') { event.stopPropagation(); closeFind(); }
          if (event.key === 'Enter') {
            event.preventDefault();
            showFindMatch(findQuery, findIndex < 0 ? 0 : findIndex + (event.shiftKey ? -1 : 1), true);
          }
        }} />
      <span role="status">{findQuery.trim() ? (findCount ? `${findIndex + 1} / ${findCount > searchResultLimit ? searchResultLimit + '+' : findCount}` : 'No matches') : ''}</span>
      <button type="button" class="icon-action" title="Previous match" aria-label="Previous match"
        disabled={!findCount} onclick={() => showFindMatch(findQuery, findIndex - 1, true)}><ChevronUp size={16} /></button>
      <button type="button" class="icon-action" title="Next match" aria-label="Next match"
        disabled={!findCount} onclick={() => showFindMatch(findQuery, findIndex + 1, true)}><ChevronDown size={16} /></button>
      <button type="button" class="icon-action" title="Close find" aria-label="Close find" onclick={closeFind}><X size={16} /></button>
    </div>
  {/if}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex (The scrollable transcript needs keyboard focus.) -->
  <div class="transcript" role="region" aria-label="Conversation transcript" tabindex="0" bind:this={transcript}
    onscroll={() => { if (visible && transcript.clientHeight) transcriptScroll = transcript.scrollTop; }}>
    {#each turns as turn}
      <article data-prompt={turn.role === 'user' ? '' : undefined} data-bookmarked={turn.bookmarked ? '' : undefined}>
        <div class="message-heading">
        <strong>{turn.role === 'user' ? 'You' : session?.name ?? 'Agent'}</strong>
        {#if turn.role === 'user' && turn.eventId != null}
          <button class="icon-action" aria-pressed={!!turn.bookmarked} disabled={savingBookmark}
            title={turn.bookmarked ? 'Remove bookmark' : 'Bookmark prompt'}
            aria-label={turn.bookmarked ? 'Remove bookmark' : 'Bookmark prompt'} onclick={() => toggleBookmark(turn)}>
            <Bookmark size={16} fill={turn.bookmarked ? 'currentColor' : 'none'} />
          </button>
        {/if}
        </div>
        <div class="turn-text">
        {#if turn.role === 'assistant'}
          <MarkdownContent text={turn.text} onLink={openLink} copyCode />
        {:else}
          <p>{turn.text}</p>
        {/if}
        </div>
      </article>
    {/each}
  </div>
  <div class="response-status" class:active={sending} role="status">
    {sending ? (cancelling ? 'Stopping…' : permissions.length ? 'Waiting for approval…' : 'Responding…') : ''}
  </div>
  {#if permissions.length}
    <div class="permissions" aria-label="Pending approvals">
      {#each permissions as permission (permission.request)}
        <div class="permission">
          <strong>Permission requested</strong>
          <PermissionDetails params={permission.params} />
          {#each permission.params.options ?? [] as option (option.optionId)}
            <button disabled={deciding !== null || cancelling || closing} onclick={() => decide(permission.request, option.optionId)}>{option.name}</button>
          {/each}
          <button disabled={deciding !== null || closing} onclick={() => decide(permission.request, null)}>Cancel Request</button>
        </div>
      {/each}
    </div>
  {/if}
  {#if session}
    <form onsubmit={send}>
      <textarea spellcheck={true} autocorrect="off" aria-label="Message to agent" placeholder={connected ? 'Message the agent…' : 'Continue this chat to send a message…'} bind:value={draft} disabled={!connected || closing} onkeydown={handleComposerKeydown} onpaste={pasteAttachments}></textarea>
      {#if attachments.length}
        <div class="attachment-strip" aria-label="Prompt attachments">
          {#each attachments as file (file.id)}
            <div class="attachment">
              {#if isAttachableImage(file.mimeType)}
                <img src={`data:${file.mimeType};base64,${file.data}`} alt="" />
              {/if}
              <span title={file.name}>{file.name}</span>
              <button class="icon-action" type="button" aria-label={'Remove ' + file.name}
                disabled={readingAttachments || closing} onclick={() => attachments = attachments.filter((entry) => entry.id !== file.id)}>
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          {/each}
        </div>
      {/if}
      {#if attachmentError}<small class="error" role="alert">{attachmentError}</small>{/if}
      <div class="composer-actions">
        {#if connected}
          <input type="file" multiple hidden bind:this={attachmentInput} onchange={pickAttachments} />
          <button type="button" class="icon-action" aria-label="Attach files" title="Attach files"
            disabled={compareAvailability() !== 'Ready'} onclick={() => attachmentInput?.click()}>
            <Paperclip size={16} aria-hidden="true" />
          </button>
          {#if readingAttachments}<small role="status">Reading attachments…</small>{/if}
          <button type="submit" class="icon-action send-action" title="Send message" aria-label="Send message"
            disabled={compareAvailability() !== 'Ready' || (!draft.trim() && !attachments.length)}>
            <Send size={18} aria-hidden="true" />
          </button>
        {:else}
          <button type="button" disabled={connecting || !sessionProvider || project !== session.project || projectBusy || sending || closing}
            title={!sessionProvider ? 'Configure the original provider to continue' : 'Continue with the original provider'}
            onclick={() => connect(true)}>{connecting ? 'Connecting…' : 'Continue'}</button>
          {#if previousResponseActive}
            <button type="button" disabled={connecting || closing || projectBusy || !sessionProvider || project !== session.project}
              onclick={stopPreviousResponseAndReconnect}>Stop Previous Response and Reconnect…</button>
          {/if}
        {/if}
        {#if sending}
          <button type="button" class="icon-action stop-action" title="Stop response" aria-label="Stop response"
            disabled={cancelling} onclick={cancel}>
            <Octagon size={18} aria-hidden="true" />
          </button>
        {/if}
      </div>
    </form>
  {/if}
</section>

{#snippet selectionControl(label: string, selection: Selection | null, model: boolean)}
  {#if selection?.choices.length}
    <label>{label}
      <select value={selection.current ?? ''} disabled={sending || closing || changingSelection}
        onchange={(event) => changeSelection(event.currentTarget, selection, model)}>
        {#if !selection.choices.some((choice) => choice.id === selection.current)}
          <option value={selection.current ?? ''} disabled>{selection.current ?? 'Choose…'}</option>
        {/if}
        {#each selection.choices as choice (choice.id)}
          <option value={choice.id}>{choice.name}</option>
        {/each}
      </select>
    </label>
  {/if}
{/snippet}

<style>
  .agent-chat:not([hidden]) { display: flex; flex: 1; flex-direction: column; min-width: 0; min-height: 0; }
  .session, form, .permission, .error { padding: .4rem .5rem; border-bottom: 1px solid var(--border); }
  .setup { display: flex; justify-content: space-between; gap: .35rem; align-items: center; flex-wrap: wrap; }
  .attachment-strip { display: flex; gap: .35rem; overflow-x: auto; padding: .25rem 0; }
  .attachment { display: flex; flex: 0 0 auto; align-items: center; gap: .35rem; max-width: 14rem; border: 1px solid var(--border); padding: .15rem .3rem; }
  .attachment span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .attachment img { width: 1.5rem; height: 1.5rem; object-fit: contain; }
  .composer-actions { display: flex; justify-content: flex-end; gap: .35rem; align-items: center; flex-wrap: wrap; }
  .selections { display: flex; flex-wrap: wrap; gap: .4rem .75rem; }
  .selections label, .selections select { min-width: 0; max-width: 100%; }
  .provider-mark { display: inline-flex; vertical-align: middle; color: var(--accent); }
  .session { display: flex; align-items: center; gap: .5rem; overflow-wrap: anywhere; color: var(--text-secondary); }
  .session-info { flex: 1; min-width: 0; }
  .end-chat { flex: none; }
  .chat-settings {
    box-sizing: border-box; width: min(36rem, calc(100vw - 2rem)); height: min(26rem, 85vh);
    color: var(--text); background: var(--surface-panel); border: 1px solid var(--border); padding: 0;
    border-radius: var(--control-radius);
  }
  .chat-settings[open] { display: flex; flex-direction: column; }
  .chat-settings-body { flex: 1; min-height: 0; overflow: auto; display: grid; align-content: start; gap: .55rem; padding: .75rem; }
  .chat-settings-actions {
    display: flex; flex: none; flex-wrap: wrap; justify-content: flex-end; align-items: center; gap: .5rem;
    padding: .5rem .75rem; background: var(--surface-chrome); border-top: 1px solid var(--border);
  }
  .chat-settings-actions button {
    background: var(--button-surface); padding: .3rem .7rem;
    border: 1px solid var(--border); border-radius: var(--control-radius);
  }
  .chat-settings::backdrop { background: rgb(0 0 0 / 45%); }
  .transcript-find { display: flex; flex-wrap: wrap; align-items: center; gap: .25rem; padding: .25rem .5rem; }
  .transcript-find input { flex: 1; min-width: 5rem; font: inherit; color: var(--text); background: var(--surface-editor); border: 1px solid var(--border); }
  .transcript-find span { font-size: .85em; white-space: nowrap; }
  :global(::highlight(agentrance-chat-find)) { background: #f4cd64; color: #151515; }
  .transcript article:global(.find-current) { outline: 1px solid var(--accent); outline-offset: -1px; }
  .transcript-nav, .message-heading { display: flex; align-items: center; gap: .25rem; }
  .transcript-nav { padding: .2rem .5rem; border-bottom: 1px solid var(--border); }
  button.icon-action {
    display: inline-flex; align-items: center; justify-content: center; flex: none;
    min-width: 1.65rem; min-height: 1.65rem; padding: .15rem; border: 0;
    border-radius: var(--control-radius); background: transparent;
  }
  button.icon-action:hover:not(:disabled) { background: var(--hover); }
  button.icon-action:focus-visible { outline: 2px solid var(--accent); }
  .composer-actions .send-action, .composer-actions .stop-action { min-width: 2rem; min-height: 2rem; border: 1px solid var(--border); }
  .composer-actions .send-action:not(:disabled) { color: var(--accent); }
  .composer-actions .stop-action { color: var(--error); }
  .response-status.active {
    flex: none; padding: .35rem .5rem; border-top: 1px solid var(--border);
    color: var(--accent); background: var(--surface-panel); font-size: .9em;
  }
  .message-heading .icon-action { margin-inline-end: .35rem; }
  .message-heading { justify-content: space-between; }
  .transcript { flex: 1 1 0px; min-height: 0; overflow: auto; overscroll-behavior: contain; }
  .transcript:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  form { flex: none; }
  article { padding: .5rem; border-bottom: 1px solid var(--border); overflow-wrap: anywhere; }
  article[data-prompt] { background: var(--surface-panel); }
  article strong { display: block; margin-bottom: .3rem; }
  p { margin: .25rem 0; white-space: pre-wrap; overflow-wrap: anywhere; }
  .permissions { max-height: 45%; overflow: auto; }
  .permission { border-inline-start: 3px solid var(--accent); }
  .error { color: var(--error); margin: 0; }
  textarea { box-sizing: border-box; width: 100%; min-height: 3.5rem; resize: vertical; }
  button, select, textarea { color: var(--text); background: var(--surface-editor); border: 1px solid var(--border); font: inherit; }
  button:disabled { opacity: .6; }
</style>
