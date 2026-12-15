// Saved conversations, per connection, kept on this machine (localStorage) like query history.
export type Msg = { role: 'user' | 'assistant'; content: string; show: string }; // content: what's sent; show: what you see
export type Chat = { id: string; title: string; at: number; db: string; msgs: Msg[] }; // at: unix seconds of the last message

const KEEP = 50; // ponytail: the 50 most recent per connection
const key = (conn: string) => `querydb.ai.chats.${conn}`;

export function loadChats(conn: string): Chat[] {
  try {
    return JSON.parse(localStorage.getItem(key(conn)) ?? '[]');
  } catch {
    return [];
  }
}

export const newest = (chats: Chat[]) => [...chats].sort((a, b) => b.at - a.at);

export function storeChats(conn: string, chats: Chat[]) {
  if (chats.length) localStorage.setItem(key(conn), JSON.stringify(newest(chats).slice(0, KEEP)));
  else localStorage.removeItem(key(conn));
}

export const title = (text: string) => {
  const line = text.trim().split('\n')[0];
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
};
