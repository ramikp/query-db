// Tags the user made, kept in localStorage so a new tag shows up before any connection uses it.
// Which tags a connection has is saved with the connection (its `tags` field).
import { ENVS } from './kinds';

const KEY = 'querydb.tags';
const load = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((t) => typeof t === 'string') : [];
  } catch {
    return [];
  }
};

export const tags = $state<{ custom: string[] }>({ custom: load() });

/** Adds a tag (trimmed, upper-cased like the defaults) and returns it; '' if the name is empty. */
export function addTag(raw: string): string {
  const t = raw.trim().replace(/\s+/g, '-').toUpperCase().slice(0, 20);
  if (t && !ENVS.includes(t) && !tags.custom.includes(t)) {
    tags.custom.push(t);
    localStorage.setItem(KEY, JSON.stringify(tags.custom));
  }
  return t;
}

/** Defaults, then the user's own, then any tag a saved connection uses that isn't in either list. */
export const allTags = (used: string[] = []): string[] => [...new Set([...ENVS, ...tags.custom, ...used])];
