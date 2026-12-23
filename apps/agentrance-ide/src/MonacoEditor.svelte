<script lang="ts">
  import type { Theme } from './theme';
  import { onMount } from 'svelte';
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

  let { path, initialText, readOnly, theme, onChange }: {
    path: string;
    initialText: string;
    readOnly: boolean;
    theme: Theme;
    onChange: (path: string, text: string) => void;
  } = $props();

  let container: HTMLDivElement;
  let instance = $state.raw<editor.IStandaloneCodeEditor>();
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

    return () => {
      change.dispose();
      view.dispose();
      model.dispose();
    };
  });

  $effect(() => instance?.updateOptions({ readOnly }));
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
