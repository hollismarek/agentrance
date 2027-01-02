<script module lang="ts">
  let nextId = 0;
</script>

<script lang="ts">
  import { Channel, invoke } from '@tauri-apps/api/core';
  import { Octagon, Play } from '@lucide/svelte';
  import { FitAddon } from '@xterm/addon-fit';
  import { Terminal, type ITheme } from '@xterm/xterm';
  import { onMount, untrack } from 'svelte';
  import '@xterm/xterm/css/xterm.css';
  import { literalMatches, matchPreview } from './search';
  import type { Theme } from './theme';

  const palettes: Record<Theme, ITheme> = {
    light: {
      background: '#ffffff', foreground: '#283441',
      cursor: '#1f6d67', cursorAccent: '#ffffff', selectionBackground: '#d5e8eb',
      black: '#283441', red: '#a52c26', green: '#27633c', yellow: '#785400',
      blue: '#2456a2', magenta: '#7c3985', cyan: '#1f6d67', white: '#d5dce5',
      brightBlack: '#576474', brightRed: '#b33530', brightGreen: '#287544',
      brightYellow: '#896000', brightBlue: '#315fbe', brightMagenta: '#954197',
      brightCyan: '#087477', brightWhite: '#ffffff',
    },
    dark: {
      background: '#181c24', foreground: '#d5dce5',
      cursor: '#70c7bb', cursorAccent: '#181c24', selectionBackground: '#304451',
      black: '#596577', red: '#ff8b83', green: '#8bd49c', yellow: '#efc675',
      blue: '#8eb7ff', magenta: '#dca0e8', cyan: '#70c7bb', white: '#d5dce5',
      brightBlack: '#909ba9', brightRed: '#ffb9aa', brightGreen: '#b4e7bb',
      brightYellow: '#ffdc96', brightBlue: '#aecaff', brightMagenta: '#edbaf4',
      brightCyan: '#9ee3d9', brightWhite: '#ffffff',
    },
  };

  let { project, visible, theme, autoStart = true }: {
    project: string | null;
    visible: boolean;
    autoStart?: boolean;
    theme: Theme;
  } = $props();

  let host: HTMLDivElement;
  let view = $state.raw<Terminal>();
  let fit: FitAddon;
  let session = $state<number>();
  let directory = $state<string>();
  let sessionRoot = $state<string>();
  let commandRunning = $state<boolean>();
  let starting = $state(false);
  let status = $derived(
    starting ? 'Starting…' : session === undefined ? 'Stopped'
      : commandRunning === undefined ? 'Shell active'
      : commandRunning ? 'Running' : 'Ready',
  );
  let error = $state('');
  let input = Promise.resolve();

  onMount(() => {
    const terminal = new Terminal({
      scrollback: 2000, cursorBlink: true, fontSize: 13, theme: palettes[theme],
      minimumContrastRatio: 4.5,
    });
    fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(host);
    view = terminal;

    function setDirectory(path: string) {
      if (session !== undefined && path && !/[\u0000-\u001f\u007f]/u.test(path)) {
        directory = path;
      }
    }
    const directoryReport = terminal.parser.registerOscHandler(1337, (data) => {
      if (!data.startsWith('CurrentDir=')) return false;
      setDirectory(data.slice('CurrentDir='.length));
      return true;
    });
    const directoryUri = terminal.parser.registerOscHandler(7, (data) => {
      try {
        const url = new URL(data);
        if (url.protocol !== 'file:') return false;
        const path = decodeURIComponent(url.pathname);
        setDirectory(/^\/[A-Za-z]:\//.test(path) ? path.slice(1) : path);
      } catch {
        return false;
      }
      return true;
    });
    const promptReport = terminal.parser.registerOscHandler(133, (data) => {
      const marker = data.split(';', 1)[0];
      if (marker !== 'A' && marker !== 'C' && marker !== 'D') return false;
      if (session !== undefined) commandRunning = marker === 'C';
      return true;
    });

    const observer = new ResizeObserver(() => {
      if (host.clientWidth && host.clientHeight) fit.fit();
    });
    observer.observe(host);
    const resize = terminal.onResize(({ cols, rows }) => {
      const id = session;
      if (id !== undefined && !starting) {
        void invoke('resize_terminal', { id, cols, rows }).catch((reason) => {
          if (session === id) reportError(reason);
        });
      }
    });
    const keyboard = terminal.onData((data) => {
      const id = session;
      if (id === undefined || starting) return;
      input = input.then(async () => {
        if (session === id) await invoke('write_terminal', { id, data });
      }).catch((reason) => { if (session === id) reportError(reason); });
    });
    return () => {
      observer.disconnect();
      directoryReport.dispose();
      directoryUri.dispose();
      promptReport.dispose();
      keyboard.dispose();
      resize.dispose();
      const id = session;
      session = undefined;
      if (id !== undefined) void invoke('stop_terminal', { id }).catch(() => {});
      terminal.dispose();
    };
  });

  $effect(() => {
    if (view) view.options.theme = palettes[theme];
  });

  $effect(() => {
    // Start on reveal, without reacting to a stop or exit while visible.
    if (visible && view && autoStart) untrack(() => { void start(); });
  });

  function reportError(reason: unknown) {
    error = String(reason);
  }

  async function start() {
    if (!view || !project || session !== undefined || starting) return;
    const terminal = view;
    const id = ++nextId;
    starting = true;
    error = '';
    session = id;
    sessionRoot = project;
    directory = undefined;
    commandRunning = undefined;
    terminal.reset();
    fit.fit();
    const output = new Channel<ArrayBuffer>();
    output.onmessage = (buffer) => {
      if (session !== id) return;
      if (!buffer.byteLength) {
        session = undefined;
        terminal.write('\r\n[Terminal exited]\r\n');
        return;
      }
      terminal.write(new Uint8Array(buffer), () => {
        if (session === id) void invoke('terminal_consumed', { id }).catch(reportError);
      });
    };
    try {
      await invoke('start_terminal', { id, cols: terminal.cols, rows: terminal.rows, output });
      if (session === id) {
        await invoke('resize_terminal', { id, cols: terminal.cols, rows: terminal.rows });
        terminal.focus();
      } else {
        await invoke('stop_terminal', { id }).catch(() => {});
      }
    } catch (reason) {
      if (session === id) {
        await invoke('stop_terminal', { id }).catch(() => {});
        session = undefined;
        reportError(reason);
      }
    } finally {
      starting = false;
    }
  }

  export function searchScrollback(query: string, limit: number) {
    const results: { row: number; text: string; preview: string }[] = [];
    const buffer = view?.buffer.active;
    if (!buffer || limit <= 0) return results;
    for (let row = 0; row < buffer.length && results.length < limit; row++) {
      const text = buffer.getLine(row)?.translateToString(true);
      if (!text) continue;
      const match = literalMatches(text, query).next().value;
      if (match) results.push({ row, text, preview: matchPreview(text, match.index) });
    }
    return results;
  }

  export function revealScrollback(row: number, expected: string) {
    if (!view || view.buffer.active.getLine(row)?.translateToString(true) !== expected) return false;
    view.scrollToLine(row);
    view.focus();
    return true;
  }

  export function hasLiveSession(): boolean {
    return starting || session !== undefined;
  }

  async function stop() {
    const id = session;
    if (id === undefined || starting) return;
    try {
      await invoke('stop_terminal', { id });
      error = '';
      if (session === id) {
        session = undefined;
        view?.write('\r\n[Terminal stopped]\r\n');
      }
    } catch (reason) {
      reportError(reason);
    }
  }
</script>

<section class="terminal-panel" aria-label="Terminal" hidden={!visible}>
  <div class="terminal-bar">
    <strong>Terminal</strong>
    {#if session !== undefined && sessionRoot}
      {#if !directory || sessionRoot !== project}
        <span class="project-root" title={sessionRoot}>
          Project: {sessionRoot.split(/[\\/]/).filter(Boolean).at(-1) ?? sessionRoot}
        </span>
      {/if}
      {#if directory}
        <span class="directory" title={directory}>{directory}</span>
      {/if}
    {/if}
    <span class="status" class:running={commandRunning === true && session !== undefined}
      aria-live="polite">{status}</span>
    {#if session !== undefined}
      <button class="terminal-action stop" disabled={starting} aria-label="Stop Terminal" title="Stop Terminal" onclick={stop}>
        <Octagon size={16} aria-hidden="true" />
      </button>
    {:else}
      <button class="terminal-action" disabled={!project || starting || !view}
        aria-label="Start Terminal" title="Start Terminal" onclick={start}>
        <Play size={16} aria-hidden="true" />
      </button>
    {/if}
  </div>
  {#if error}<p role="alert">{error}</p>{/if}
  <div class="terminal-screen" bind:this={host}></div>
</section>

<style>
  .terminal-panel:not([hidden]) {
    display: flex;
    flex: 1 1 0;
    flex-direction: column;
    overflow: hidden;
  }
  .terminal-bar {
    display: flex;
    align-items: center;
    gap: var(--control-gap);
    padding: 4px 8px;
    background: var(--surface-chrome);
  }
  .directory, .project-root {
    min-width: 0;
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--text-secondary);
  }
  .project-root { flex: 0 1 auto; }
  .status { margin-left: auto; white-space: nowrap; color: var(--text-secondary); }
  .status.running { color: var(--accent); font-weight: 600; }
  button {
    border: 1px solid var(--border);
    border-radius: var(--control-radius);
    background: var(--button-surface);
    color: var(--text);
    font: inherit;
    white-space: nowrap;
  }
  button:focus-visible { outline: 2px solid var(--accent); }
  button:disabled { opacity: .65; }
  .terminal-action {
    display: grid;
    place-items: center;
    width: var(--toolbar-control-size);
    height: var(--toolbar-control-size);
    padding: 0;
    border: 0;
    background: transparent;
  }
  .stop { color: var(--error); }
  .terminal-action:hover:not(:disabled) { background: var(--hover); }
  .terminal-screen {
    flex: 1;
    min-height: 0;
    overflow: hidden;
    background: var(--surface-editor);
    padding: 4px 8px;
  }
  p { margin: 4px 8px; color: var(--error); }
</style>
