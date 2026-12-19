<script lang="ts">
  import { untrack } from 'svelte';
  import { Channel, invoke } from '@tauri-apps/api/core';
  import { providerInitials, resolveProviderIcon, type Provider } from '@agentrance/providers';
  import { Bot, Code, CodeXml, Play, Sparkles, Terminal } from '@lucide/svelte';
  import MarkdownContent from './MarkdownContent.svelte';
  import PermissionDetails from './PermissionDetails.svelte';

  type Permission = {
    request: string | number;
    params: {
      toolCall?: unknown;
      options?: { optionId: string; name: string }[];
    };
  };
  type ChatEvent = { kind: 'delta'; data: string }
    | { kind: 'permission'; data: Permission }
    | { kind: 'permission_resolved'; data: Pick<Permission, 'request'> }
    | { kind: 'permissions_cleared' }
    | { kind: 'history_error'; data: string }
    | { kind: 'disconnected' };
  type Turn = { role: 'user' | 'assistant'; text: string };
  type SavedChat = { id: string; name: string; providerId: string; project: string };
  type SavedTranscript = [SavedChat, Turn[]];

  let { project, projectBusy, providers, timeout, visible, saved, onSettings, onState }: {
    project: string | null;
    projectBusy: boolean;
    providers: Provider[];
    timeout: number;
    visible: boolean;
    saved?: SavedTranscript;
    onSettings: () => void;
    onState: (state: { name: string; pending: number; connecting: boolean; project?: string; sessionId?: string }) => void;
  } = $props();

  let provider = $state('');
  let selectedProvider = $derived(providers.find((entry) => entry.id === provider) ?? providers[0]);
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
  let historyError = $state('');
  let transcript: HTMLDivElement;

  // The saved transcript is supplied once when this tab opens.
  function loadInitialTranscript(initial: SavedTranscript | undefined) {
    if (!initial) return;
    session = { ...initial[0] };
    for (const turn of initial[1]) turns.push({ ...turn });
  }
  const providerMarks = { copilot: Bot, codex: CodeXml, gemini: Sparkles, opencode: Code, terminal: Terminal };

  loadInitialTranscript(untrack(() => saved));
  $effect(() => onState({
    name: session?.name ?? 'New Chat', pending: permissions.length, connecting,
    project: session?.project, sessionId: session?.id,
  }));

  $effect.pre(() => {
    turns.at(-1)?.text;
    if (visible && transcript && transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 48) {
      requestAnimationFrame(() => { if (transcript) transcript.scrollTop = transcript.scrollHeight; });
    }
  });

  async function start() {
    if (!project || projectBusy || !selectedProvider || session || closing) return;
    session = { id: crypto.randomUUID(), name: selectedProvider.name, project, providerId: selectedProvider.id };
    await connect(false);
  }

  async function connect(resume: boolean) {
    if (!session || projectBusy || session.project !== project || connecting || closing || connected) return;
    const { id, providerId } = session;
    connecting = true;
    error = '';
    permissions = [];
    const events = new Channel<ChatEvent>();
    events.onmessage = (event) => {
      if (session?.id !== id) return;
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
      } else if (event.kind === 'history_error') {
        historyError = 'Could not save part of this transcript: ' + event.data;
      } else {
        connected = false;
        permissions = [];
        error = 'Provider disconnected.';
      }
    };
    try {
      await invoke('open_chat', { id, providerId, expectedProject: project, events, resume });
      connected = !error;
    } catch (reason) {
      error = String(reason);
      permissions = [];
      if (!resume) session = undefined;
    } finally {
      connecting = false;
    }
  }

  function handleComposerKeydown(event: KeyboardEvent & { currentTarget: HTMLTextAreaElement }) {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!event.repeat) event.currentTarget.form?.requestSubmit();
  }

  async function send(event: SubmitEvent) {
    event.preventDefault();
    if (!session || !connected || sending || closing || !draft.trim()) return;
    const { id } = session;
    const text = draft;
    const pendingIndex = turns.length;
    sending = true;
    error = '';
    draft = '';
    turns.push({ role: 'user', text });
    try {
      await invoke('prompt_chat', { id, text, timeoutMinutes: timeout });
    } catch (reason) {
      if (session?.id === id) {
        if (reason && typeof reason === 'object' && 'message' in reason &&
            typeof reason.message === 'string') {
          error = reason.message;
          if ('dispatched' in reason && reason.dispatched === false) {
            turns.splice(pendingIndex, 1);
            draft = draft ? text + '\n\n' + draft : text;
          }
        } else {
          error = String(reason);
        }
      }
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

  export function hasLocalChatState(): boolean {
    return sending || draft.trim().length > 0 || permissions.length > 0 || !!historyError;
  }

  export async function requestClose(): Promise<boolean> {
    if (connecting || closing) return false;
    closing = true;
    try {
      if (hasLocalChatState() &&
          !(await invoke<boolean>('confirm_chat_close'))) return false;
      if (session) {
        await invoke('close_chat', { id: session.id });
        session = undefined;
      }
      return true;
    } catch (reason) {
      error = String(reason);
      return false;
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
      {session.name} · {session.project} · {connecting ? 'Connecting…' : connected ? 'Connected' : 'History'}
      {#if !connected && !connecting}
        <button type="button" disabled={!sessionProvider || project !== session.project || projectBusy || sending || closing}
          title={!sessionProvider ? 'Configure the original provider to continue' : 'Continue with the original provider'}
          onclick={() => connect(true)}>Continue</button>
      {/if}
    </div>
  {:else}
    <div class="session setup">
      {#if providers.length}
        <label>Provider <select value={selectedProvider?.id} onchange={(event) => provider = event.currentTarget.value}>
          {#each providers as entry (entry.id)}<option value={entry.id}>{entry.name}</option>{/each}
        </select></label>
        {#if project}
          <button class="icon-action" disabled={projectBusy || closing} aria-label="Start Chat" title="Start Chat" onclick={start}>
            <Play size={16} aria-hidden="true" />
          </button>
        {/if}
      {:else}
        <button onclick={onSettings}>Configure Providers…</button>
      {/if}
    </div>
  {/if}
  {#if historyError}<p class="error" role="alert">{historyError}</p>{/if}
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  <div class="transcript" bind:this={transcript}>
    {#each turns as turn}
      <article>
        <strong>{turn.role === 'user' ? 'You' : session?.name ?? 'Agent'}</strong>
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
  {#if connected || draft || sending}
    <form onsubmit={send}>
      <textarea aria-label="Message to agent" placeholder="Message the agent…" bind:value={draft} disabled={!connected || closing} onkeydown={handleComposerKeydown}></textarea>
      <div>
        <button disabled={!connected || sending || closing || !draft.trim()}>Send</button>
        {#if sending}<button type="button" disabled={cancelling} onclick={cancel}>{cancelling ? 'Stopping…' : 'Stop Response'}</button>{/if}
      </div>
    </form>
  {/if}
</section>

<style>
  .agent-chat:not([hidden]) { display: flex; flex: 1; flex-direction: column; min-width: 0; min-height: 0; }
  .session, form, .permission, .error { padding: .4rem .5rem; border-bottom: 1px solid var(--border); }
  .setup, form div { display: flex; justify-content: space-between; gap: .35rem; align-items: center; flex-wrap: wrap; }
  .provider-mark { display: inline-flex; vertical-align: middle; color: var(--accent); }
  .session { overflow-wrap: anywhere; color: var(--text-secondary); }
  .transcript { flex: 1; min-height: 0; overflow: auto; }
  article { padding: .5rem; border-bottom: 1px solid var(--border); overflow-wrap: anywhere; }
  article strong { display: block; margin-bottom: .3rem; }
  p { margin: .25rem 0; white-space: pre-wrap; overflow-wrap: anywhere; }
  .permissions { max-height: 45%; overflow: auto; }
  .permission { border-inline-start: 3px solid var(--accent); }
  .error { color: var(--error); margin: 0; }
  textarea { box-sizing: border-box; width: 100%; min-height: 3.5rem; resize: vertical; }
  button, select, textarea { color: var(--text); background: var(--surface-editor); border: 1px solid var(--border); font: inherit; }
  .icon-action {
    display: grid; place-items: center;
    width: var(--toolbar-control-size); height: var(--toolbar-control-size);
    padding: 0; border: 0; border-radius: var(--control-radius);
    background: transparent; cursor: pointer;
  }
  .icon-action:hover:not(:disabled) { background: var(--hover); }
  .icon-action:focus-visible { outline: 2px solid var(--accent); }
  button:disabled { opacity: .6; }
</style>
