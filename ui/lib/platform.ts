// macOS or not: shortcuts use ⌘ on a Mac and Ctrl elsewhere, and the window chrome differs
// (macOS: hidden title bar with traffic lights over the page; Windows / Linux: a normal title bar).
export const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.userAgent);
if (typeof document !== 'undefined') document.documentElement.dataset.os = isMac ? 'mac' : 'other';

/** The shortcut modifier: ⌘ on macOS, Ctrl elsewhere. */
export const mod = (e: KeyboardEvent) => (isMac ? e.metaKey : e.ctrlKey);

/** A shortcut label written the Mac way ("⇧⌘N"), shown the local way ("Ctrl+Shift+N" off macOS). */
export const keys = (s: string) => (isMac ? s : s.replace(/⇧⌘/g, 'Ctrl+Shift+').replace(/⌘/g, 'Ctrl+').replace(/↵/g, 'Enter'));

/** Where passwords are kept, in the platform's own words. */
export const vault = isMac ? 'macOS Keychain' : /Windows/.test(navigator.userAgent) ? 'Windows Credential Manager' : 'system keyring';
