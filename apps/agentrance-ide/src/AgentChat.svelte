<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { Channel, invoke } from '@tauri-apps/api/core';
  import { providerInitials, resolveProviderIcon, type Provider } from '@agentrance/providers';
  import { Bookmark, Bot, ChevronDown, ChevronUp, ArrowDownToLine, Code, CodeXml, Sparkles, Terminal } from '@lucide/svelte';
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

  let { project, projectBusy, providers, timeout, visible, saved, onSettings, onStartRequest, onEnd, onState }: {
    project: string | null;
    projectBusy: boolean;
    providers: Provider[];
    timeout: number;
    visible: boolean;
    saved?: SavedTranscript;
    onSettings: () => void;
    onStartRequest: () => void;
    onEnd: () => void;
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
  let savingBookmark = $state(false);
  let navigationAnchor: { element: HTMLElement; top: number; selector: string } | undefined;
  let hasPrompts = $derived(turns.some((turn) => turn.role === 'user'));
  let hasBookmarks = $derived(turns.some((turn) => turn.bookmarked));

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
    transcript.scrollTop = offsets[index];
    navigationAnchor = { element: entries[index], top: transcript.scrollTop, selector };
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

  $effect.pre(() => {
    turns.at(-1)?.text;
    if (visible && transcript && (!navigationAnchor || Math.abs(navigationAnchor.top - transcript.scrollTop) >= 2) && transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 48) {
      requestAnimationFrame(() => { if (transcript) transcript.scrollTop = transcript.scrollHeight; });
    }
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

  export function compareAvailability() {
    if (connecting) return 'Connecting';
    if (!session || !connected) return 'Disconnected';
    return sending || closing || changingSelection || projectBusy ? 'Busy' : 'Ready';
  }

  async function send(event: SubmitEvent) {
    event.preventDefault();
    if (!draft.trim() || compareAvailability() !== 'Ready') return;
    const text = draft;
    draft = '';
    await sendPrompt(text, true);
  }

  export async function sendComparePrompt(text: string, onDispatched: () => void) {
    return sendPrompt(text, false, onDispatched);
  }

  async function sendPrompt(text: string, restoreDraft: boolean, onDispatched?: () => void) {
    const availability = compareAvailability();
    if (availability !== 'Ready' || !session) return 'Skipped · ' + availability;
    const { id } = session;
    const pendingIndex = turns.length;
    sending = true;
    error = '';
    navigationAnchor = undefined;
    turns.push({ role: 'user', text });
    void tick().then(() => {
      if (session?.id === id && transcript) transcript.scrollTop = transcript.scrollHeight;
    });
    const savedPrompt = new Channel<number>();
    savedPrompt.onmessage = (eventId) => {
      if (session?.id === id && turns[pendingIndex]?.role === 'user') turns[pendingIndex].eventId = eventId;
      onDispatched?.();
    };
    try {
      const { eventId, stopReason } = await invoke<{ eventId: number | null; stopReason?: string | null }>(
        'prompt_chat', { id, text, timeoutMinutes: timeout, saved: savedPrompt },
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
            turns.splice(pendingIndex, 1);
            if (restoreDraft) draft = draft ? text + '\n\n' + draft : text;
          }
        } else {
          error = String(reason);
        }
      }
      return 'Failed · ' + (reason && typeof reason === 'object' && 'message' in reason ? String(reason.message) : String(reason));
    } finally {
      if (session?.id === id) {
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
    return previousResponseActive || sending || draft.trim().length > 0 || permissions.length > 0 || !!historyError;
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
        {session.name} · {session.project} · {connecting ? 'Connecting…' : connected ? 'Connected' : 'History'}
      </span>
      {#if connected}
        <button type="button" disabled={readingMemory || closing} onclick={readProviderMemory}>Sample memory</button>
      {/if}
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
    </div>
  {/if}
  {#if connected && agentState}
    {#if agentState.selection?.choices.length || agentState.model?.choices.length}
      <div class="session selections">
        {@render selectionControl('Agent', agentState.selection, false)}
        {@render selectionControl('Model', agentState.model, true)}
      </div>
    {/if}
  {/if}
  {#if selectionWarning}<p class="error" role="alert">{selectionWarning}</p>{/if}
  {#if historyError}<p class="error" role="alert">{historyError}</p>{/if}
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  {#if turns.length}
    <div class="transcript-nav" role="group" aria-label="Transcript navigation">
      <button class="icon-action" title="Previous prompt" aria-label="Previous prompt" disabled={!hasPrompts}
        onclick={() => navigateTranscript('[data-prompt]', -1)}><ChevronUp size={16} /></button>
      <button class="icon-action" title="Next prompt" aria-label="Next prompt" disabled={!hasPrompts}
        onclick={() => navigateTranscript('[data-prompt]', 1)}><ChevronDown size={16} /></button>
      <button class="icon-action" title="Jump to latest" aria-label="Jump to latest"
        onclick={() => { navigationAnchor = undefined; transcript.scrollTop = transcript.scrollHeight; }}><ArrowDownToLine size={16} /></button>
      <button class="icon-action" title="Previous bookmark" aria-label="Previous bookmark" disabled={!hasBookmarks}
        onclick={() => navigateTranscript('[data-bookmarked]', -1, true)}><Bookmark size={14} /><ChevronUp size={12} /></button>
      <button class="icon-action" title="Next bookmark" aria-label="Next bookmark" disabled={!hasBookmarks}
        onclick={() => navigateTranscript('[data-bookmarked]', 1, true)}><Bookmark size={14} /><ChevronDown size={12} /></button>
    </div>
  {/if}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex (The scrollable transcript needs keyboard focus.) -->
  <div class="transcript" role="region" aria-label="Conversation transcript" tabindex="0" bind:this={transcript}>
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
        {#if turn.role === 'assistant'}
          <MarkdownContent text={turn.text} onLink={openLink} />
        {:else}
          <p>{turn.text}</p>
        {/if}
      </article>
    {/each}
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
      <textarea aria-label="Message to agent" placeholder={connected ? 'Message the agent…' : 'Continue this chat to send a message…'} bind:value={draft} disabled={!connected || closing} onkeydown={handleComposerKeydown}></textarea>
      <div class="composer-actions">
        {#if connected}
          <button disabled={sending || closing || changingSelection || !draft.trim()}>Send</button>
        {:else}
          <button type="button" disabled={connecting || !sessionProvider || project !== session.project || projectBusy || sending || closing}
            title={!sessionProvider ? 'Configure the original provider to continue' : 'Continue with the original provider'}
            onclick={() => connect(true)}>{connecting ? 'Connecting…' : 'Continue'}</button>
          {#if previousResponseActive}
            <button type="button" disabled={connecting || closing || projectBusy || !sessionProvider || project !== session.project}
              onclick={stopPreviousResponseAndReconnect}>Stop Previous Response and Reconnect…</button>
          {/if}
        {/if}
        {#if sending}<button type="button" disabled={cancelling} onclick={cancel}>{cancelling ? 'Stopping…' : 'Stop Response'}</button>{/if}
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
  .composer-actions { display: flex; justify-content: flex-end; gap: .35rem; align-items: center; flex-wrap: wrap; }
  .selections { display: flex; flex-wrap: wrap; gap: .4rem .75rem; }
  .selections label, .selections select { min-width: 0; max-width: 100%; }
  .provider-mark { display: inline-flex; vertical-align: middle; color: var(--accent); }
  .session { display: flex; align-items: center; gap: .5rem; overflow-wrap: anywhere; color: var(--text-secondary); }
  .session-info { flex: 1; min-width: 0; }
  .end-chat { flex: none; }
  .transcript-nav, .message-heading { display: flex; align-items: center; gap: .25rem; }
  .transcript-nav { padding: .2rem .5rem; border-bottom: 1px solid var(--border); }
  button.icon-action {
    display: inline-flex; align-items: center; justify-content: center; flex: none;
    min-width: 1.65rem; min-height: 1.65rem; padding: .15rem; border: 0;
    border-radius: var(--control-radius); background: transparent;
  }
  button.icon-action:hover:not(:disabled) { background: var(--hover); }
  button.icon-action:focus-visible { outline: 2px solid var(--accent); }
  .message-heading .icon-action { margin-inline-end: .35rem; }
  .message-heading { justify-content: space-between; }
  .transcript { flex: 1 1 0px; min-height: 0; overflow: auto; overscroll-behavior: contain; }
  .transcript:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  form { flex: none; }
  article { padding: .5rem; border-bottom: 1px solid var(--border); overflow-wrap: anywhere; }
  article strong { display: block; margin-bottom: .3rem; }
  p { margin: .25rem 0; white-space: pre-wrap; overflow-wrap: anywhere; }
  .permissions { max-height: 45%; overflow: auto; }
  .permission { border-inline-start: 3px solid var(--accent); }
  .error { color: var(--error); margin: 0; }
  textarea { box-sizing: border-box; width: 100%; min-height: 3.5rem; resize: vertical; }
  button, select, textarea { color: var(--text); background: var(--surface-editor); border: 1px solid var(--border); font: inherit; }
  button:disabled { opacity: .6; }
</style>
