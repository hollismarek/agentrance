<script lang="ts">
  import { X } from '@lucide/svelte';

  let { title, titleId, disabled = false, onClose }: {
    title: string;
    titleId?: string;
    disabled?: boolean;
    onClose: () => void;
  } = $props();
</script>

<div class="dialog-titlebar">
  <h2 id={titleId}>{title}</h2>
  <button type="button" aria-label={'Close ' + title} title={'Close ' + title} {disabled} onclick={onClose}>
    <X size={16} aria-hidden="true" />
  </button>
</div>

<style>
  .dialog-titlebar {
    display: flex;
    flex: none;
    align-items: center;
    justify-content: space-between;
    padding: .5rem .75rem;
    background: var(--surface-chrome);
    border-bottom: 1px solid var(--border);
  }
  h2 { margin: 0; font-size: 1rem; }
  button {
    display: grid;
    place-items: center;
    flex: none;
    box-sizing: border-box;
    width: var(--toolbar-control-size);
    height: var(--toolbar-control-size);
    padding: 0;
    color: var(--text);
    border: 0;
    border-radius: var(--control-radius);
    background: transparent;
  }
  button:hover:not(:disabled) { background: var(--hover); }
  button:disabled { opacity: .6; }
</style>
