// Saved conversations, per connection, kept on this machine (localStorage) like query history.
export type Step = { label: string; detail?: string };
// content: what's sent; show: what you see; work: how a reply was made (shown above it, never sent back)
export type Msg = { role: 'user' | 'assistant'; content: string; show: string; work?: { ms: number; steps: Step[] } };
export type Chat = { id: string; title: string; at: number; db: string; msgs: Msg[]; pinned?: boolean }; // at: unix seconds of the last message

const KEEP = 50; // ponytail: per connection, the 50 most recent besides the pinned ones
const key = (conn: string) => `querydb.ai.chats.${conn}`;

export function loadChats(conn: string): Chat[] {
  try {
    return JSON.parse(localStorage.getItem(key(conn)) ?? '[]');
  } catch {
    return [];
  }
}

export const newest = (chats: Chat[]) => [...chats].sort((a, b) => b.at - a.at);

/** What's saved: every pinned conversation and the most recent others. */
export const kept = (chats: Chat[]) => [...chats.filter((c) => c.pinned), ...newest(chats.filter((c) => !c.pinned)).slice(0, KEEP)];

export function storeChats(conn: string, chats: Chat[]) {
  if (chats.length) localStorage.setItem(key(conn), JSON.stringify(kept(chats)));
  else localStorage.removeItem(key(conn));
}

/** Every connection's conversations. */
export function clearChats() {
  for (const k of Object.keys(localStorage)) if (k.startsWith(key(''))) localStorage.removeItem(k);
}

export const title = (text: string) => {
  const line = text.trim().split('\n')[0];
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
};
