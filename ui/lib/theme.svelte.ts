// Light / dark / follow-macOS theme. Sets <html data-theme> (which app.css keys off) and the native title bar.
import { invoke } from '@tauri-apps/api/core';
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
    // Windows 11: paint the title bar in the app's bar colour (the colours are read back from app.css)
    const css = getComputedStyle(document.documentElement);
    invoke('titlebar_color', { bg: css.getPropertyValue(barVar).trim(), fg: css.getPropertyValue('--text').trim() }).catch(() => {});
  } catch {}
}

// Which colour the title bar takes: the page under it. Home and Connections sit on --surface, the workspace on --sunken.
let barVar = '--sunken';
export function setTitleBar(cssVar: '--surface' | '--sunken') {
  if (cssVar === barVar) return;
  barVar = cssVar;
  apply();
}

export function setTheme(choice: ThemeChoice) {
  theme.choice = choice;
  localStorage.setItem(KEY, choice);
  apply();
}

media.addEventListener('change', apply);
apply();
