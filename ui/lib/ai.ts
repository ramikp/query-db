// The AI panel's prompt building and reply parsing (pure; the state is in ai.svelte.ts).
import type { Driver } from './api';

export type Table = { name: string; columns: string[]; indexes?: string[] };

const LANGUAGE: Record<Driver, string> = {
  postgres: 'PostgreSQL SQL',
  mysql: 'MySQL SQL',
  sqlite: 'SQLite SQL',
  mongodb: 'a single MongoDB database command as strict JSON, such as {"find":"users","filter":{"plan":"pro"},"limit":50}',
  neo4j: 'Neo4j Cypher',
};

/** The names that appear as words in `text` first, so they survive the size limit. */
export function mentionedFirst(names: string[], text: string): string[] {
  const words = new Set(text.toLowerCase().match(/[\p{L}\p{N}_]+/gu));
  const hit = (n: string) => words.has(n.toLowerCase()) || words.has(n.toLowerCase().replace(/s$/, ''));
  return [...names.filter(hit), ...names.filter((n) => !hit(n))];
}

/** `all`: every table name; `tables`: the ones whose columns we send. */
export function systemPrompt(driver: Driver, all: string[], tables: Table[]): string {
  const detail = tables.map((t) => `${t.name}(${t.columns.join(', ')})${t.indexes?.length ? `\n  indexes: ${t.indexes.join('; ')}` : ''}`);
  return [
    `You help with a ${driver} database inside a database client. Write queries as ${LANGUAGE[driver]}.`,
    'Put each query in its own fenced code block. Be brief. Use only tables and columns listed below; if one you need is missing, say so.',
    'The user reviews and runs queries themselves. Point out any statement that changes or deletes data.',
    `Tables: ${all.join(', ') || '(none)'}`,
    ...detail,
  ].join('\n');
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A reply's text as safe HTML: escaped first, then headings, bullets, `code` and **bold**. */
export function format(text: string): string {
  return esc(text)
    .replace(/^#{1,6} +(.*)$/gm, '<b>$1</b>')
    .replace(/^(\s*)[-*] +/gm, '$1• ')
    .split(/`([^`\n]+)`/)
    .map((s, i) => (i % 2 ? `<code>${s}</code>` : s.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')))
    .join('');
}

export type Part = { code: boolean; text: string };

/** A reply as text and code blocks. Reasoning models' <think> blocks are dropped. */
export function parts(reply: string): Part[] {
  return reply
    .replace(/<think>[\s\S]*?<\/think>/g, '')
    .split(/```[^\n]*\n([\s\S]*?)```/)
    .map((text, i) => ({ code: i % 2 === 1, text: text.trim() }))
    .filter((p) => p.text);
}
