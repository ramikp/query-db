// Saved conversations, per connection, kept encrypted on this computer (store.ts) like query history.
import { getItem, removeItem, removePrefix, setItem } from './store';

export type Step = { label: string; detail?: string };
// content: what's sent; show: what you see; work: how a reply was made (shown above it, never sent back);
// exports: queries the assistant made CSV files of (set only on tool-calling replies; older replies guess from the question)
export type Msg = { role: 'user' | 'assistant'; content: string; show: string; work?: { ms: number; steps: Step[] }; exports?: string[] };
export type Chat = { id: string; title: string; at: number; db: string; msgs: Msg[]; pinned?: boolean }; // at: unix seconds of the last message

const KEEP = 50; // ponytail: per connection, the 50 most recent besides the pinned ones
const key = (conn: string) => `querydb.ai.chats.${conn}`;

export function loadChats(conn: string): Chat[] {
  try {
    return JSON.parse(getItem(key(conn)) ?? '[]');
  } catch {
    return [];
  }
}

export const newest = (chats: Chat[]) => [...chats].sort((a, b) => b.at - a.at);

/** What's saved: every pinned conversation and the most recent others. */
export const kept = (chats: Chat[]) => [...chats.filter((c) => c.pinned), ...newest(chats.filter((c) => !c.pinned)).slice(0, KEEP)];

export function storeChats(conn: string, chats: Chat[]) {
  if (chats.length) setItem(key(conn), JSON.stringify(kept(chats)));
  else removeItem(key(conn));
}

/** Every connection's conversations. */
export const clearChats = () => removePrefix(key(''));

/** A short name for a conversation from its first message: no filler or question mark, cut at the first clause, capital first letter. */
export const title = (text: string) => {
  let t = text.trim().split('\n')[0]
    .replace(/^(?:(?:hi|hey|hello|ok|okay|so|please|kindly)\b[,!. ]*)+/i, '')
    .replace(/^(?:can|could|would|will) you (?:please )?/i, '')
    .replace(/^(?:i (?:want|need|would like) (?:you )?to |i'd like to |help me |let'?s )/i, '')
    .replace(/^(?:tell me|show me|give me|let me know)\s+/i, 'Show ')
    .replace(/[?!.\s]+$/, '');
  t = t.split(/[:;]\s|\s[—–-]\s/)[0].trim() || t; // "Summarize this database: what it stores…" → "Summarize this database"
  t = t.charAt(0).toUpperCase() + t.slice(1);
  return t.length > 48 ? `${t.slice(0, t.lastIndexOf(' ', 47) > 20 ? t.lastIndexOf(' ', 47) : 47)}…` : t || 'New conversation';
};
