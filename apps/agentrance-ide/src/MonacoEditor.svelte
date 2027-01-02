<script lang="ts">
  import type { FilePosition } from './navigationHistory';
  import type { Theme } from './theme';
  import { onMount, untrack } from 'svelte';
  import { editor, Uri } from 'monaco-editor';
  import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
  import CssWorker from 'monaco-editor/language/css/css.worker.js?worker';
  import HtmlWorker from 'monaco-editor/language/html/html.worker.js?worker';
  import JsonWorker from 'monaco-editor/language/json/json.worker.js?worker';
  import TypeScriptWorker from 'monaco-editor/language/typescript/ts.worker.js?worker';

  Object.assign(globalThis, {
    MonacoEnvironment: {
      getWorker(_moduleId: string, label: string) {
        switch (label) {
          case 'css': case 'less': case 'scss': return new CssWorker();
          case 'html': case 'handlebars': case 'razor': return new HtmlWorker();
          case 'json': return new JsonWorker();
          case 'typescript': case 'javascript': return new TypeScriptWorker();
          default: return new EditorWorker();
        }
      },
    },
  });

  let { path, initialText, readOnly, visible, theme, navigation, onChange, onPosition, onJump }: {
    path: string;
    initialText: string;
    readOnly: boolean;
    visible: boolean;
    theme: Theme;
    navigation?: FilePosition;
    onPosition: (position: FilePosition) => void;
    onJump: (from: FilePosition, to: FilePosition) => void;
    onChange: (path: string, text: string) => void;
  } = $props();

  let container: HTMLDivElement;
  let instance = $state.raw<editor.IStandaloneCodeEditor>();
  let previousViewport: Pick<FilePosition, 'scrollTop' | 'scrollLeft'> | undefined;
  let appliedNavigation: FilePosition | undefined;

  function currentPosition(view: editor.IStandaloneCodeEditor): FilePosition | undefined {
    const selection = view.getSelection();
    if (!selection) return;
    const singleLine = selection.startLineNumber === selection.endLineNumber;
    return {
      line: singleLine ? selection.startLineNumber : selection.positionLineNumber,
      column: singleLine ? selection.startColumn : selection.positionColumn,
      length: singleLine ? selection.endColumn - selection.startColumn : 0,
      scrollTop: view.getScrollTop(),
      scrollLeft: view.getScrollLeft(),
    };
  }

  onMount(() => {
    const model = editor.createModel(initialText, undefined, Uri.from({ scheme: 'project', path: '/' + path }));
    const view = editor.create(container, {
      model,
      ariaLabel: 'Editor for ' + path,
      theme: theme === 'dark' ? 'vs-dark' : 'vs',
      automaticLayout: true,
      minimap: { enabled: false },
      readOnly,
    });
    instance = view;
    const change = model.onDidChangeContent(() => onChange(path, model.getValue(undefined, true)));

    let mounted = true;
    function capturePosition() {
      if (!visible || !container.clientHeight || !container.clientWidth) return;
      const position = currentPosition(view);
      if (!position) return;
      previousViewport = { scrollTop: position.scrollTop, scrollLeft: position.scrollLeft };
      onPosition(position);
    }
    const cursor = view.onDidChangeCursorSelection(capturePosition);
    const scroll = view.onDidScrollChange(capturePosition);

    function recordJump(event: MouseEvent | KeyboardEvent) {
      const isJump = event instanceof MouseEvent
        ? event.button === 0
        : event.key === 'PageUp' || event.key === 'PageDown';
      if (!visible || !isJump) return;
      const from = currentPosition(view);
      if (!from) return;
      // Monaco handles the click or page key after the capture listener.
      requestAnimationFrame(() => {
        if (!mounted || !visible) return;
        const to = currentPosition(view);
        if (to && (to.line !== from.line || to.column !== from.column || to.length !== from.length)) {
          onJump(from, to);
        }
      });
    }
    container.addEventListener('mousedown', recordJump, true);
    container.addEventListener('keydown', recordJump, true);

    return () => {
      mounted = false;
      container.removeEventListener('mousedown', recordJump, true);
      container.removeEventListener('keydown', recordJump, true);
      cursor.dispose();
      scroll.dispose();
      change.dispose();
      view.dispose();
      model.dispose();
    };
  });

  $effect(() => instance?.updateOptions({ readOnly }));
  $effect(() => {
    if (!instance || !visible) return;
    const view = instance;
    const location = navigation;
    untrack(() => {
      const viewport = previousViewport;
      view.layout();
      if (location && location !== appliedNavigation) {
        appliedNavigation = location;
        const { line, column, length, scrollTop, scrollLeft } = location;
        view.setSelection({ startLineNumber: line, endLineNumber: line, startColumn: column, endColumn: column + length });
        if (scrollTop === undefined) view.revealLineInCenter(line, editor.ScrollType.Immediate);
        else view.setScrollPosition({ scrollTop, scrollLeft }, editor.ScrollType.Immediate);
        view.focus();
      } else if (viewport) {
        view.setScrollPosition(viewport, editor.ScrollType.Immediate);
      }
    });
  });
  $effect(() => {
    if (!instance) return;
    const colors = getComputedStyle(document.documentElement);
    const name = 'agentrance-' + theme;
    editor.defineTheme(name, {
      base: theme === 'dark' ? 'vs-dark' : 'vs',
      inherit: true,
      rules: [],
      colors: { 'editor.background': colors.getPropertyValue('--surface-editor').trim() },
    });
    editor.setTheme(name);
  });
</script>

<div class="editor" bind:this={container}></div>

<style>
  .editor { flex: 1; min-width: 0; min-height: 0; }
</style>
