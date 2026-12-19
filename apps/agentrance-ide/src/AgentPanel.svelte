<script lang="ts">
  import { invoke } from '@tauri-apps/api/core';
  import { History, Plus, X } from '@lucide/svelte';
  import type { Provider } from '@agentrance/providers';
  import { tick } from 'svelte';
  import AgentChat from './AgentChat.svelte';

  let { project, projectBusy, providers, timeout, visible, onSettings, onPending }: {
    project: string | null;
    projectBusy: boolean;
    providers: Provider[];
    timeout: number;
    visible: boolean;
    onSettings: () => void;
    onPending: (count: number) => void;
  } = $props();

  type ChatTab = {
    id: number;
    sessionId?: string;
    saved?: [{ id: string; name: string; providerId: string; project: string }, { role: 'user' | 'assistant'; text: string }[]];
    name: string;
    pending: number;
    connecting: boolean;
    project?: string;
    closing?: boolean;
    view?: ReturnType<typeof AgentChat>;
  };
  let nextId = 1;
  let tabs = $state<ChatTab[]>([{ id: nextId, name: 'New Chat', pending: 0, connecting: false }]);
  let selected = $state(nextId);

  type HistoryEntry = { id: string; name: string; preview: string };
  let history = $state<HistoryEntry[]>([]);
  let historyProject = $state<string>();
  let historyBusy = $state(false);
  let historyError = $state('');
  let historyVisible = $derived(historyProject !== undefined && historyProject === project);

  async function toggleHistory() {
    if (historyVisible) {
      historyProject = undefined;
      return;
    }
    if (!project || historyBusy) return;
    const root = project;
    historyProject = root;
    historyBusy = true;
    historyError = '';
    history = [];
    try {
      history = await invoke<HistoryEntry[]>('list_chat_history', { project: root });
    } catch (reason) {
      historyError = String(reason);
    } finally {
      historyBusy = false;
    }
  }

  async function openHistory(sessionId: string) {
    if (!project || historyBusy) return;
    const root = project;
    const existing = tabs.find((tab) => tab.sessionId === sessionId);
    if (existing) {
      selected = existing.id;
      historyProject = undefined;
      return;
    }
    historyBusy = true;
    historyError = '';
    try {
      const saved = await invoke<NonNullable<ChatTab['saved']>>('read_chat_history', { id: sessionId });
      if (project !== root || saved[0].project !== root) return;
      const id = ++nextId;
      tabs.push({ id, sessionId, saved, name: saved[0].name, pending: 0, connecting: false });
      selected = id;
      historyProject = undefined;
    } catch (reason) {
      historyError = String(reason);
    } finally {
      historyBusy = false;
    }
  }

  $effect(() => onPending(tabs.reduce((count, tab) => count + tab.pending, 0)));

  function newChat() {
    historyProject = undefined;
    const id = ++nextId;
    tabs.push({ id, name: 'New Chat', pending: 0, connecting: false });
    selected = id;
  }

  export function hasLocalChatState(): boolean {
    return tabs.some((tab) => tab.view?.hasLocalChatState());
  }

  export function revealPending() {
    historyProject = undefined;
    const active = tabs.find((tab) => tab.id === selected);
    if (active?.pending) return;
    const pending = tabs.find((tab) => tab.pending);
    if (pending) selected = pending.id;
  }

  async function closeChat(tab: ChatTab) {
    if (!tab.view || tab.closing || tab.connecting) return;
    tab.closing = true;
    try {
      if (!(await tab.view.requestClose())) return;
      const index = tabs.indexOf(tab);
      if (index < 0) return;
      tabs.splice(index, 1);
      if (selected === tab.id) selected = tabs[Math.min(index, tabs.length - 1)]?.id ?? 0;
    } finally {
      tab.closing = false;
    }
  }

  async function navigateTab(event: KeyboardEvent, id: number) {
    const index = tabs.findIndex((tab) => tab.id === id);
    const next = event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length
      : event.key === 'ArrowRight' ? (index + 1) % tabs.length
      : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1;
    if (next < 0) return;
    event.preventDefault();
    const target = tabs[next].id;
    selected = target;
    await tick();
    document.getElementById('agent-tab-' + target)?.focus();
  }
</script>

<aside class="agent-panel" aria-label="Agent chat" hidden={!visible}>
  <header>
    <strong>Agent Chat</strong>
    <div class="header-actions">
      <button class="icon-action" aria-label="Chat History" title="Chat History" aria-pressed={historyVisible}
        disabled={!project || projectBusy || historyBusy} onclick={toggleHistory}><History size={16} aria-hidden="true" /></button>
      <button class="icon-action" aria-label="New Chat" title="New Chat"
        disabled={!project || projectBusy} onclick={newChat}><Plus size={16} aria-hidden="true" /></button>
    </div>
  </header>
  {#if historyVisible}
    <div class="history" aria-label="Chat History">
      {#if historyError}<p class="empty" role="alert">{historyError}</p>
      {:else if historyBusy}<p class="empty">Loading history…</p>
      {:else if !history.length}<p class="empty">No saved chats for this project.</p>{/if}
      {#each history as entry (entry.id)}
        <button disabled={historyBusy || projectBusy} onclick={() => openHistory(entry.id)}>
          <strong>{entry.name}</strong> {entry.preview}
        </button>
      {/each}
    </div>
  {/if}
  {#if tabs.length}
    <div class="chat-tabs" role="tablist" aria-label="Chats">
      {#each tabs as tab (tab.id)}
        <div class="chat-tab" class:active={selected === tab.id} role="presentation">
          <button class="tab-name" role="tab" id={'agent-tab-' + tab.id} aria-selected={selected === tab.id}
            aria-controls={'agent-chat-' + tab.id} tabindex={selected === tab.id ? 0 : -1}
            title={tab.project ? tab.name + ' · ' + tab.project : tab.name}
            onclick={() => { historyProject = undefined; selected = tab.id; }} onkeydown={(event) => navigateTab(event, tab.id)}>
            <span>{tab.name}{tabs.some((other) => other.id !== tab.id && other.name === tab.name) ? ' ' + tab.id : ''}</span>
            {#if tab.pending}<span class="pending" aria-label={tab.pending + ' pending approvals'}>{tab.pending}</span>{/if}
          </button>
          <button class="icon-action close" aria-label={'Close ' + tab.name} title={'Close ' + tab.name}
            disabled={tab.connecting || tab.closing} onclick={() => closeChat(tab)}><X size={13} aria-hidden="true" /></button>
        </div>
      {/each}
    </div>
    {#each tabs as tab (tab.id)}
      <div class="chat-view" role="tabpanel" id={'agent-chat-' + tab.id}
        aria-labelledby={'agent-tab-' + tab.id} hidden={historyVisible || selected !== tab.id}>
        <AgentChat bind:this={tab.view} {project} {projectBusy} {providers} {timeout}
          visible={visible && !historyVisible && selected === tab.id} saved={tab.saved} {onSettings}
          onState={(state) => {
            tab.name = state.name;
            tab.pending = state.pending;
            tab.connecting = state.connecting;
            tab.project = state.project;
            tab.sessionId = state.sessionId;
          }} />
      </div>
    {/each}
  {:else if !historyVisible}
    <p class="empty">Use New Chat to start a conversation.</p>
  {/if}
</aside>

<style>
  .header-actions { display: flex; gap: .25rem; }
  .history { flex: 1; min-height: 0; overflow: auto; }
  .history button {
    display: block; width: 100%; padding: .5rem; text-align: start; color: var(--text);
    background: var(--surface-editor); border: 0; border-bottom: 1px solid var(--border);
    overflow-wrap: anywhere; font: inherit;
  }
  .history button:hover:not(:disabled) { background: var(--hover); }

  .agent-panel:not([hidden]) {
    display: flex; flex: 0 0 clamp(14rem, 33%, 27rem); flex-direction: column;
    min-width: 0; min-height: 0; border-left: 1px solid var(--border); background: var(--surface-editor);
  }
  header {
    display: flex; align-items: center; justify-content: space-between;
    padding-inline: .5rem; min-height: var(--toolbar-height); border-bottom: 1px solid var(--border);
  }
  .chat-tabs { display: flex; overflow-x: auto; background: var(--surface-chrome); border-bottom: 1px solid var(--border); }
  .chat-tab {
    display: flex; align-items: center; min-width: 5.5rem; max-width: 12rem;
    border-inline-end: 1px solid var(--border);
  }
  .chat-tab.active { background: var(--surface-editor); box-shadow: inset 0 -2px var(--accent); }
  button { color: var(--text); font: inherit; border: 0; background: transparent; cursor: pointer; }
  button:disabled { opacity: .42; cursor: default; }
  button:hover:not(:disabled) { background: var(--hover); }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .icon-action { display: grid; place-items: center; width: var(--toolbar-control-size); height: var(--toolbar-control-size); padding: 0; }
  .close { flex: none; width: 20px; }
  .tab-name { display: flex; align-items: center; gap: var(--control-gap); min-width: 0; padding: .4rem; }
  .tab-name span:first-child { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .pending { color: #283441; background: #efc675; padding-inline: .2em; border-radius: 3px; }
  .chat-view:not([hidden]) { display: flex; flex: 1; min-height: 0; }
  .empty { padding: .5rem; color: var(--text-secondary); }
  @media (max-width: 700px) {
    .agent-panel:not([hidden]) {
      position: absolute; z-index: 19; inset-block: 0; right: 0;
      width: min(22rem, 78%); box-shadow: -4px 0 12px rgb(0 0 0 / 18%);
    }
  }
</style>
