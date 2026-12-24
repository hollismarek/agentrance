<script lang="ts">
  import { invoke } from '@tauri-apps/api/core';

  type Action = 'enable' | 'disable' | 'reload' | 'remove';
  type Extension = {
    path: string;
    enabled: boolean;
    manifest: {
      id: string;
      name: string;
      version: string;
      executable: string;
      args: string[];
      platforms: string[];
      activationFiles: string[];
      hostApiMajor: number;
      contributions: { kind: string; label: string; placement?: string }[];
    };
  };

  let { open, project, testing = $bindable(false) }: { open: boolean; project: string | null; testing?: boolean } = $props();
  let extensions = $state<Extension[]>([]);
  let busy = $state(false);
  let error = $state('');
  let result = $state('');

  $effect(() => {
    if (open) void refresh('list_extensions');
  });

  async function refresh(command: string, args?: { id: string; action: Action }) {
    busy = true;
    result = '';
    error = '';
    try {
      const entries = await invoke<Extension[] | null>(command, args);
      if (entries) extensions = entries;
    } catch (reason) {
      error = String(reason);
    } finally {
      busy = false;
    }
  }

  async function testWorker(id: string) {
    testing = true;
    result = '';
    error = '';
    try {
      const capabilities = await invoke<string[]>('test_extension_worker', { id });
      result = capabilities.length ? 'Worker initialized: ' + capabilities.join(', ') : 'Worker initialized.';
    } catch (reason) {
      error = String(reason);
    } finally {
      testing = false;
    }
  }

  async function cancelTest() {
    try {
      await invoke('cancel_worker_probe');
    } catch (reason) {
      error = String(reason);
    }
  }

  function update(id: string, action: Action) {
    return refresh('update_extension', { id, action });
  }
</script>

<section aria-labelledby="extension-settings-heading">
  <h3 id="extension-settings-heading">Extensions</h3>
  <p>Manage local manifests. Changes apply immediately. Open a project to test an enabled worker.</p>
  <button type="button" disabled={busy || testing} onclick={() => refresh('add_extension')}>Add Local Extension…</button>
  {#if testing}<button type="button" onclick={cancelTest}>Cancel Worker Test</button>{/if}
  {#if result}<p role="status">{result}</p>{/if}
  {#if error}<p role="alert">{error}</p>{/if}
  {#each extensions as { path, enabled, manifest } (manifest.id)}
    <fieldset disabled={busy || testing}>
      <legend>{manifest.name} {manifest.version} · {enabled ? 'Enabled' : 'Disabled'}</legend>
      <p>{path}</p>
      <p>Worker {manifest.executable}</p>
      <p>Arguments <code>{JSON.stringify(manifest.args)}</code></p>
      <p>Platforms {manifest.platforms.join(', ') || 'Any'}</p>
      <p>Activation files {manifest.activationFiles.join(', ') || 'None declared'}</p>
      <p>Host API major {manifest.hostApiMajor}</p>
      {#if manifest.contributions.length}
        <ul>
          {#each manifest.contributions as contribution}
            <li>{contribution.label} ({contribution.placement ?? contribution.kind})</li>
          {/each}
        </ul>
      {/if}
      <div class="actions">
        <button type="button" onclick={() => update(manifest.id, enabled ? 'disable' : 'enable')}>{enabled ? 'Disable' : 'Enable'}</button>
        <button type="button" disabled={!enabled || !project} onclick={() => testWorker(manifest.id)}>Test Worker…</button>
        <button type="button" onclick={() => update(manifest.id, 'reload')}>Reload Manifest</button>
        <button type="button" onclick={() => update(manifest.id, 'remove')}>Remove</button>
      </div>
    </fieldset>
  {/each}
</section>

<style>
  section { display: grid; gap: .5rem; margin-top: 1rem; }
  h3, p { margin: 0; overflow-wrap: anywhere; }
  fieldset { min-width: 0; border: 1px solid var(--border); }
  section > button { justify-self: start; }
  .actions { display: flex; flex-wrap: wrap; gap: .35rem; }
  button { font: inherit; color: var(--text); background: var(--surface-editor); border: 1px solid var(--border); }
</style>
