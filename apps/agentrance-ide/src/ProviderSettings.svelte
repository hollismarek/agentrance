<script lang="ts">
  import { invoke } from '@tauri-apps/api/core';
  import { untrack } from 'svelte';
  import {
    providerIconOptions, providerIsConfigured, providerPreset, providersFromForms, toProviderForm, uniqueProvider,
    type Provider, type ProviderForm, type ProviderIcon,
  } from '@agentrance/providers';

  let { initial, timeout, open, onSave, onSavingChange }: {
    initial: Provider[];
    timeout: number;
    open: boolean;
    onSave: (providers: Provider[], timeout: number) => Promise<void>;
    onSavingChange: (saving: boolean) => void;
  } = $props();
  let forms = $state<ProviderForm[]>([]);
  let minutes = $state(30);
  let selection = $state('custom');
  let detected = $state<Provider[]>([]);
  let selected = $derived(detected.find((provider) => provider.id === selection));
  let scanning = $state(false);
  let saving = $state(false);
  let feedback = $state('');
  let wasOpen = false;

  $effect.pre(() => {
    if (open && !wasOpen) {
      forms = initial.map(toProviderForm);
      minutes = timeout;
      feedback = '';
    }
    wasOpen = open;
  });

  $effect(() => {
    if (open) untrack(() => { void discover(); });
  });

  function add(provider: Provider) {
    forms.push(toProviderForm(uniqueProvider(provider, forms, '')));
  }

  async function discover() {
    if (scanning) return;
    scanning = true;
    try {
      detected = await invoke<Provider[]>('discover_ide_providers');
      if (!detected.some((provider) => provider.id === selection)) selection = 'custom';
      feedback = detected.length ? '' : 'No providers detected. You can add one manually.';
    } catch (error) {
      feedback = String(error);
    } finally {
      scanning = false;
    }
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (saving) return;
    if (!forms.length && initial.length) {
      feedback = 'Add at least one provider before saving.';
      return;
    }
    saving = true;
    onSavingChange(true);
    feedback = '';
    try {
      const providers = forms.length ? providersFromForms(forms, false) : [];
      await onSave(providers, minutes);
    } catch (error) {
      feedback = String(error);
    } finally {
      saving = false;
      onSavingChange(false);
    }
  }
</script>

<form id="provider-settings" onsubmit={save}>
  <h3>Providers</h3>
  <p>Sessions start in the project selected in Explorer. Sign in through your provider’s CLI.</p>
  <label>Response timeout (minutes) <input type="number" min="1" max="1440" required bind:value={minutes} /></label>
  <div class="actions">
    <select aria-label="Detected or custom provider" bind:value={selection}>
      <option value="custom">Custom ACP provider</option>
      {#each detected as provider (provider.id)}
        <option value={provider.id}>{provider.name}</option>
      {/each}
    </select>
    <button type="button" disabled={saving || (selection !== 'custom' &&
      (!selected || scanning || providerIsConfigured(selected, forms)))}
      onclick={() => add(selected ?? providerPreset('custom'))}>Add provider</button>
    <button type="button" disabled={scanning || saving} onclick={discover}>Detect providers</button>
  </div>
  {#each forms as form, index (form.id)}
    <fieldset disabled={saving}>
      <legend>{form.name || 'Provider ' + (index + 1)}</legend>
      <label>Display name <input required bind:value={form.name} /></label>
      <label>Executable <input required bind:value={form.executable} /></label>
      <label>Icon <select value={form.icon ?? 'auto'} onchange={(event) => form.icon = event.currentTarget.value as ProviderIcon}>
        {#each providerIconOptions as icon (icon.value)}<option value={icon.value}>{icon.label}</option>{/each}
      </select></label>
      {#each form.args as _, row}
        <label>Argument {row + 1} <input bind:value={form.args[row]} /></label>
        <button type="button" onclick={() => form.args.splice(row, 1)}>Remove argument {row + 1}</button>
      {/each}
      <button type="button" onclick={() => form.args.push('')}>Add argument</button>
      {#each form.pathAdditions as _, row}
        <label>Additional PATH directory {row + 1} <input required bind:value={form.pathAdditions[row]} /></label>
        <button type="button" onclick={() => form.pathAdditions.splice(row, 1)}>Remove PATH directory {row + 1}</button>
      {/each}
      <button type="button" onclick={() => form.pathAdditions.push('')}>Add PATH directory</button>
      {#each form.env as variable, row}
        <div class="environment">
          <label>Variable name <input required bind:value={variable.key} /></label>
          <label>Value <input type="password" bind:value={variable.value} /></label>
          <button type="button" onclick={() => form.env.splice(row, 1)}>Remove variable</button>
        </div>
      {/each}
      <button type="button" onclick={() => form.env.push({ key: '', value: '' })}>Add environment variable</button>
      <button type="button" onclick={() => forms.splice(index, 1)}>Remove provider</button>
    </fieldset>
  {/each}
  {#if feedback}<p role="status">{feedback}</p>{/if}
</form>

<style>
  form { display: grid; gap: .5rem; }
  h3, p { margin: 0; }
  p { color: var(--text-secondary); }
  .actions, .environment { display: flex; flex-wrap: wrap; gap: .35rem; align-items: end; }
  fieldset { display: grid; gap: .35rem; min-width: 0; border: 1px solid var(--border); }
  label { display: grid; gap: .15rem; }
  input, select, button { font: inherit; color: var(--text); background: var(--surface-editor); border: 1px solid var(--border); }
  button { justify-self: start; padding: .2rem .45rem; }
  button:disabled { opacity: .6; }
</style>
