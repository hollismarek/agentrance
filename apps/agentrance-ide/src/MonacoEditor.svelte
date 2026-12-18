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

  let { path, initialText, openPaths, readOnly, theme, onChange }: {
    path: string;
    initialText: string;
    openPaths: string[];
    readOnly: boolean;
    theme: Theme;
    onChange: (path: string, text: string) => void;
  } = $props();

  let container: HTMLDivElement;
  let instance = $state.raw<editor.IStandaloneCodeEditor>();
  let latestOnChange = $derived(onChange);
  const models = new Map<string, editor.ITextModel>();
  const modelChanges = new Map<string, { dispose: () => void }>();
  const viewStates = new Map<string, editor.ICodeEditorViewState | null>();
  let selectedPath = '';

  onMount(() => {
    const view = editor.create(container, {
      theme: theme === 'dark' ? 'vs-dark' : 'vs',
      automaticLayout: true,
      minimap: { enabled: false },
      readOnly,
    });
    instance = view;

    return () => {
      view.dispose();
      for (const change of modelChanges.values()) change.dispose();
      for (const model of models.values()) model.dispose();
    };
  });

  $effect(() => {
    if (!instance) return;
    const activePath = path;
    const activeText = initialText;
    if (selectedPath && selectedPath !== activePath) {
      viewStates.set(selectedPath, instance.saveViewState());
    }
    let model = models.get(activePath);
    if (!model) {
      model = editor.createModel(activeText, undefined, Uri.from({ scheme: 'project', path: '/' + activePath }));
      models.set(activePath, model);
      modelChanges.set(activePath, model.onDidChangeContent(() =>
        latestOnChange(activePath, model!.getValue(undefined, true))));
    }
    instance.setModel(model);
    instance.updateOptions({ ariaLabel: 'Editor for ' + activePath });
    const viewState = viewStates.get(activePath);
    if (viewState) instance.restoreViewState(viewState);
    selectedPath = activePath;
    instance.focus();
  });

  $effect(() => {
    if (!instance) return;
    const kept = new Set(openPaths);
    for (const [modelPath, model] of models) {
      if (kept.has(modelPath)) continue;
      modelChanges.get(modelPath)?.dispose();
      modelChanges.delete(modelPath);
      model.dispose();
      models.delete(modelPath);
      viewStates.delete(modelPath);
    }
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
  .editor { flex: 1; min-height: 0; }
</style>
