// Light / dark / follow-macOS theme. Sets <html data-theme> (which app.css keys off) and the native title bar.
import { getCurrentWindow } from '@tauri-apps/api/window';

export type ThemeChoice = 'system' | 'light' | 'dark';

const KEY = 'querydb.theme';
const media = matchMedia('(prefers-color-scheme: dark)');
const saved = localStorage.getItem(KEY);

export const theme = $state<{ choice: ThemeChoice }>({
  choice: saved === 'light' || saved === 'dark' ? saved : 'system',
});

function apply() {
  const dark = theme.choice === 'dark' || (theme.choice === 'system' && media.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  try {
    // null = follow macOS. Outside the Tauri window (plain browser) there is no native window: ignore.
    getCurrentWindow().setTheme(theme.choice === 'system' ? null : theme.choice).catch(() => {});
  } catch {}
}

export function setTheme(choice: ThemeChoice) {
  theme.choice = choice;
  localStorage.setItem(KEY, choice);
  apply();
}

media.addEventListener('change', apply);
apply();
