<script lang="ts">
  import { Channel, invoke } from '@tauri-apps/api/core';
  import { providerInitials, resolveProviderIcon, type Provider } from '@agentrance/providers';
  import { Bot, Code, CodeXml, Ellipsis, Play, Sparkles, Terminal } from '@lucide/svelte';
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
    | { kind: 'disconnected' };
  type Turn = { role: 'user' | 'assistant'; text: string };

  let { project, projectBusy, providers, timeout, visible, onSettings, onPending }: {
    project: string | null;
    projectBusy: boolean;
    providers: Provider[];
    timeout: number;
    visible: boolean;
    onSettings: () => void;
    onPending: (count: number) => void;
  } = $props();

  let provider = $state('');
  let selectedProvider = $derived(providers.find((entry) => entry.id === provider) ?? providers[0]);
  let session = $state<{ id: string; name: string; project: string; icon: ReturnType<typeof resolveProviderIcon> }>();
  let turns = $state<Turn[]>([]);
  let permissions = $state<Permission[]>([]);
  let deciding = $state<string | number | null>(null);
  let draft = $state('');
  let error = $state('');
  let connecting = $state(false);
  let sending = $state(false);
  let cancelling = $state(false);
  let connected = $state(false);
  let transcript: HTMLDivElement;
  const providerMarks = { copilot: Bot, codex: CodeXml, gemini: Sparkles, opencode: Code, terminal: Terminal };

  $effect(() => onPending(permissions.length));

  $effect.pre(() => {
    turns.at(-1)?.text;
    if (transcript && transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 48) {
      requestAnimationFrame(() => { if (transcript) transcript.scrollTop = transcript.scrollHeight; });
    }
  });

  async function start() {
    if (!project || projectBusy || !selectedProvider || session) return;
    const id = crypto.randomUUID();
    session = { id, name: selectedProvider.name, project, icon: resolveProviderIcon(selectedProvider) };
    connecting = true;
    error = '';
    turns = [];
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
      } else {
        connected = false;
        permissions = [];
        error = 'Provider disconnected.';
      }
    };
    try {
      await invoke('open_chat', { id, providerId: selectedProvider.id, events });
      connected = !error;
    } catch (reason) {
      error = String(reason);
      permissions = [];
      session = undefined;
    } finally {
      connecting = false;
    }
  }

  async function send(event: SubmitEvent) {
    event.preventDefault();
    if (!session || !connected || sending || !draft.trim()) return;
    const { id } = session;
    const text = draft;
    sending = true;
    error = '';
    draft = '';
    turns.push({ role: 'user', text });
    try {
      await invoke('prompt_chat', { id, text, timeoutMinutes: timeout });
    } catch (reason) {
      if (session?.id === id) {
        error = String(reason);
        if (!draft.trim()) draft = text;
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

  async function close() {
    if (!session || connecting) return;
    try {
      await invoke('close_chat', { id: session.id });
      session = undefined;
      connected = false;
      sending = false;
      cancelling = false;
      permissions = [];
      deciding = null;
    } catch (reason) { error = String(reason); }
  }

  async function decide(request: Permission['request'], option: string | null) {
    if (!session || deciding !== null) return;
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

<aside class="agent-panel" aria-label="Agent chat" hidden={!visible}>
  <header>
    <strong>Agent Chat</strong>
    {#if session}
      <details class="session-actions" onfocusout={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) event.currentTarget.open = false;
      }}>
        <summary class="icon-action" aria-label="Session Actions" title="Session Actions">
          <Ellipsis size={16} aria-hidden="true" />
        </summary>
        <div><button disabled={connecting} onclick={close}>Close Session</button></div>
      </details>
    {/if}
  </header>
  {#if session}
    {@const Mark = session.icon === 'kiro' || session.icon === 'generic' ? null : providerMarks[session.icon]}
    <div class="session" title={session.project}>
      <span class="provider-mark" aria-hidden="true">
        {#if Mark}<Mark size={14} />{:else}{session.icon === 'kiro' ? 'K' : providerInitials(session.name)}{/if}
      </span>
      {session.name} · {session.project} · {connecting ? 'Connecting…' : connected ? 'Connected' : 'Disconnected'}
    </div>
  {:else}
    <div class="session setup">
      {#if providers.length}
        <label>Provider <select value={selectedProvider?.id} onchange={(event) => provider = event.currentTarget.value}>
          {#each providers as entry (entry.id)}<option value={entry.id}>{entry.name}</option>{/each}
        </select></label>
        {#if project}
          <button class="icon-action" disabled={projectBusy} aria-label="Start Chat" title="Start Chat" onclick={start}>
            <Play size={16} aria-hidden="true" />
          </button>
        {/if}
      {:else}
        <button onclick={onSettings}>Configure Providers…</button>
      {/if}
    </div>
  {/if}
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
            <button disabled={deciding !== null || cancelling} onclick={() => decide(permission.request, option.optionId)}>{option.name}</button>
          {/each}
          <button disabled={deciding !== null} onclick={() => decide(permission.request, null)}>Cancel Request</button>
        </div>
      {/each}
    </div>
  {/if}
  {#if session}
    <form onsubmit={send}>
      <textarea aria-label="Message to agent" placeholder="Message the agent…" bind:value={draft} disabled={!connected}></textarea>
      <div>
        <button disabled={!connected || sending || !draft.trim()}>Send</button>
        {#if sending}<button type="button" disabled={cancelling} onclick={cancel}>{cancelling ? 'Stopping…' : 'Stop Response'}</button>{/if}
      </div>
    </form>
  {/if}
</aside>

<style>
  .agent-panel:not([hidden]) {
    display: flex; flex: 0 0 clamp(14rem, 33%, 27rem); flex-direction: column;
    min-width: 0; min-height: 0; border-left: 1px solid var(--border); background: var(--surface-editor);
  }
  header, .session, form, .permission, .error { padding: .4rem .5rem; border-bottom: 1px solid var(--border); }
  header, .setup, form div { display: flex; justify-content: space-between; gap: .35rem; align-items: center; flex-wrap: wrap; }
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
  .session-actions { position: relative; }
  .session-actions summary::-webkit-details-marker { display: none; }
  .session-actions div {
    position: absolute; inset-inline-end: 0; z-index: 1;
    padding: var(--control-gap); white-space: nowrap;
    border: 1px solid var(--border); background: var(--surface-panel);
  }
  button:disabled { opacity: .6; }
  @media (max-width: 700px) {
    .agent-panel:not([hidden]) {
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
