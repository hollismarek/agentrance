<script lang="ts">
  import { defaultRoleBriefs, type ChatBriefs, type ChatRole } from './workspaces';

  let { customName = $bindable(), role = $bindable(), briefs = $bindable({}), disabled = false }: {
    customName?: string;
    role?: ChatRole;
    briefs?: ChatBriefs;
    disabled?: boolean;
  } = $props();

  function setBrief(key: ChatRole, value?: string) {
    briefs = { ...briefs, [key]: value };
  }
</script>

<label>Chat name
  <input type="text" placeholder="Use provider and role" bind:value={customName} {disabled} />
</label>
<label>Chat role
  <select value={role ?? ''} {disabled} onchange={(event) => {
    const value = event.currentTarget.value;
    role = value === 'coder' || value === 'reviewer' ? value : undefined;
  }}>
    <option value="">Unassigned</option>
    <option value="coder">Coder</option>
    <option value="reviewer">Reviewer</option>
  </select>
</label>
{#if role}
  {@const key = role}
  <label>Role brief
    <textarea rows="4" value={briefs[key] ?? defaultRoleBriefs[key]} {disabled}
      oninput={(event) => setBrief(key, event.currentTarget.value)}></textarea>
  </label>
  <button type="button" disabled={disabled || briefs[key] === undefined}
    onclick={() => setBrief(key)}>Reset Brief to Default</button>
  <p>The role is a local label. Send the brief to instruct the agent. Tool permissions stay the same.</p>
{/if}

<style>
  label { display: grid; gap: .25rem; }
  textarea { width: 100%; box-sizing: border-box; resize: vertical; }
  input, textarea, select, button { font: inherit; color: var(--text); background: var(--surface-editor); border: 1px solid var(--border); }
  button { justify-self: start; }
  p { margin: 0; color: var(--text-secondary); }
</style>
