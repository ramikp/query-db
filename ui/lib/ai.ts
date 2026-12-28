// The AI panel's prompt building and reply parsing (pure; the state is in ai.svelte.ts).
import type { Driver } from './api';

export type Table = { name: string; columns: string[]; indexes?: string[] };

const LANGUAGE: Record<Driver, string> = {
  postgres: 'PostgreSQL SQL',
  mysql: 'MySQL SQL',
  sqlite: 'SQLite SQL',
  duckdb: 'DuckDB SQL',
  mssql: 'Microsoft SQL Server T-SQL',
  firebird: 'Firebird SQL (one statement, no trailing semicolon)',
  hana: 'SAP HANA SQL (one statement, no trailing semicolon)',
  db2: 'IBM Db2 SQL (one statement, no trailing semicolon)',
  oracle: 'Oracle SQL (one statement, no trailing semicolon)',
  mongodb: 'a single MongoDB database command as strict JSON, such as {"find":"users","filter":{"plan":"pro"},"limit":50}',
  neo4j: 'Neo4j Cypher',
  redis: 'a single Redis command, such as HGETALL user:1',
  druid: 'Apache Druid SQL',
  clickhouse: 'ClickHouse SQL',
  trino: 'Trino SQL',
  turso: 'SQLite SQL (libSQL)',
  d1: 'SQLite SQL',
  databricks: 'Databricks SQL',
  snowflake: 'Snowflake SQL',
  opensearch: 'an OpenSearch REST request: a line like POST my-index/_search, then a JSON body, such as {"query":{"match_all":{}},"size":50}',
};

/** The names that appear as words in `text` first, so they survive the size limit. */
export function mentionedFirst(names: string[], text: string): string[] {
  const words = new Set(text.toLowerCase().match(/[\p{L}\p{N}_]+/gu));
  const hit = (n: string) => words.has(n.toLowerCase()) || words.has(n.toLowerCase().replace(/s$/, ''));
  return [...names.filter(hit), ...names.filter((n) => !hit(n))];
}

/** Drivers whose queries `isRead` can judge, so the assistant may run them itself. The rest (JSON commands, Cypher, Redis) get answers in text only: you run the query. */
export const canRun = (driver: Driver) => !['mongodb', 'neo4j', 'redis', 'opensearch'].includes(driver);

/**
 * True for one plain read query. The assistant runs what passes without asking, so this errs on the side of refusing:
 * a second statement, a backslash (escapes differ by database) or any write keyword anywhere (even inside a WITH) fails.
 */
export function isRead(sql: string): boolean {
  if (sql.includes('\\')) return false;
  const s = sql
    .replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""')
    .trim()
    .replace(/;\s*$/, '');
  return /^(select|with|show|explain|describe|desc|values)\b/i.test(s) && !s.includes(';')
    && !/\b(insert|update|delete|drop|alter|truncate|create|grant|revoke|merge|call|exec|execute|into|attach|detach|vacuum|copy|set|lock)\b/i.test(s);
}

export const language = (driver: Driver) => LANGUAGE[driver];

/** The table list and columns, as the prompts show them. */
export function schemaText(all: string[], tables: Table[]): string {
  const detail = tables.map((t) => `${t.name}(${t.columns.join(', ')})${t.indexes?.length ? `\n  indexes: ${t.indexes.join('; ')}` : ''}`);
  return [`Tables: ${all.join(', ') || '(none)'}`, ...detail].join('\n');
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Inside one line: `code` and **bold**. The text is already escaped.
const inline = (s: string) =>
  s.split(/`([^`]+)`/)
    .map((t, i) => (i % 2 ? `<code>${t}</code>` : t.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')))
    .join('');

const cells = (row: string, tag: string) =>
  `<tr>${row.replace(/^\||\|$/g, '').split('|').map((c) => `<${tag}>${inline(c.trim())}</${tag}>`).join('')}</tr>`;

/**
 * A reply's text as safe HTML: escaped first, then the markdown models usually write (headings, lists, tables,
 * `code`, **bold**). A list item's "**Label:**" becomes its title.
 */
export function format(text: string): string {
  const out: string[] = [];
  let open = ''; // the block being filled: p, ul, ol or table
  const block = (tag: string) => {
    if (tag === open) return false;
    if (open) out.push(`</${open}>`);
    if (tag) out.push(`<${tag}>`);
    open = tag;
    return true;
  };
  for (const line of esc(text).split('\n')) {
    const t = line.trim();
    let m: RegExpMatchArray | null;
    if (!t) block('');
    else if ((m = t.match(/^#{1,6} +(.*)$/))) {
      block('');
      out.push(`<h4>${inline(m[1])}</h4>`);
    } else if (/^\|.*\|$/.test(t)) {
      const head = block('table');
      if (!/^[|:\- ]+$/.test(t)) out.push(cells(t, head ? 'th' : 'td'));
    } else if ((m = line.match(/^(\s*)(?:[-*•]|(\d+)\.) +(.*)$/))) {
      const [, indent, number, rest] = m;
      block(number ? (indent && open === 'ul' ? 'ul' : 'ol') : indent && open === 'ol' ? 'ol' : 'ul');
      const attrs = `${indent ? ' class="sub"' : ''}${number ? ` value="${number}"` : ''}`;
      out.push(`<li${attrs}>${inline(rest).replace(/^<b>([^<]+?):<\/b> */, '<b class="label">$1</b>')}</li>`);
    } else {
      if (!block('p')) out.push('<br>');
      out.push(inline(t));
    }
  }
  block('');
  return out.join('');
}

export type Part = { code: boolean; text: string; ask?: string[] }; // ask: follow-up questions, shown as buttons

/** A reply as text and code blocks. Reasoning models' <think> blocks are dropped. */
export function parts(reply: string): Part[] {
  return reply
    .replace(/<think>[\s\S]*?<\/think>/g, '')
    .split(/```[^\n]*\n([\s\S]*?)```/)
    .map((text, i) => ({ code: i % 2 === 1, text: text.trim() }))
    .filter((p) => p.text)
    .flatMap((p): Part[] => {
      const m = p.code ? null : p.text.match(/^(?:#{1,6} *)?\**Ask next:?\**[ \t]*\n([\s\S]*)$/im);
      if (!m) return [p];
      const ask = m[1].split('\n').map((l) => l.replace(/^\s*(?:[-*•]|\d+\.) +/, '').replace(/\*\*|`/g, '').trim()).filter(Boolean);
      return [{ code: false, text: p.text.slice(0, m.index).trim() }, { code: false, text: '', ask }].filter((q) => q.text || q.ask);
    });
}
