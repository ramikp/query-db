// The Settings page: open from the gear in any header, or ⌘,
export type SettingsTab = 'general' | 'data' | 'editor' | 'assistant' | 'about';
export const settings = $state<{ open: boolean; tab: SettingsTab }>({ open: false, tab: 'general' });
export function openSettings(tab?: SettingsTab) {
  if (tab) settings.tab = tab;
  settings.open = true;
}
