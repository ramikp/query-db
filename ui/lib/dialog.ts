import { invoke } from '@tauri-apps/api/core';
import { ask } from '@tauri-apps/plugin-dialog';
import { general } from './prefs.svelte';

/** showModal(), without the focus ring the browser puts on the first button. Text fields keep their focus, so typing still starts at once. */
export function openModal(d?: HTMLDialogElement) {
  d?.showModal();
  const a = document.activeElement;
  if (a instanceof HTMLButtonElement || a instanceof HTMLAnchorElement) a.blur();
}

/** After an export: if the setting is on, offers to show the saved file in Finder / Explorer. Never throws. */
export async function offerReveal(path: string) {
  if (!general.exportPopup) return;
  try {
    if (await ask('Show the exported file in its folder?', { title: 'Export complete', okLabel: 'Show in folder', cancelLabel: 'Close' })) await invoke('plugin:opener|reveal_item_in_dir', { paths: [path] });
  } catch {
    // the file is saved either way
  }
}
