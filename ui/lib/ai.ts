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

/** Drivers whose queries `isRead` can judge, so the assistant may run them itself. The rest (JSON commands, Cypher, Redis) keep the paste-and-run flow. */
export const canUseTools = (driver: Driver) => !['mongodb', 'neo4j', 'redis', 'opensearch'].includes(driver);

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

const fn = (name: string, description: string) => ({
  type: 'function',
  function: {
    name,
    description,
    parameters: { type: 'object', properties: { sql: { type: 'string', description: 'One query, no trailing semicolon.' } }, required: ['sql'] },
  },
});

export const TOOLS = [
  fn('run_query', 'Run one read-only query on the connected database. Returns the columns, the first rows and the total row count, or the error. Use it to look at data and to check that a query works. Anything that is not a plain read is refused.'),
  fn('export_csv', 'Make a CSV file of every row a read-only query returns. The app shows the user a Download button; you get back only the row count. Use it when the user wants an export or download.'),
];

export const language = (driver: Driver) => LANGUAGE[driver];

/** The table list and columns, as the prompts show them. */
export function schemaText(all: string[], tables: Table[]): string {
  const detail = tables.map((t) => `${t.name}(${t.columns.join(', ')})${t.indexes?.length ? `\n  indexes: ${t.indexes.join('; ')}` : ''}`);
  return [`Tables: ${all.join(', ') || '(none)'}`, ...detail].join('\n');
}

/** `all`: every table name; `tables`: the ones whose columns we send. `tools`: the assistant can run queries itself; `rows`: it sees result rows. */
export function systemPrompt(driver: Driver, all: string[], tables: Table[], tools = false, rows = true): string {
  const how = tools
    ? [
        'Be brief. Use only tables and columns listed below; if one you need is missing, say so.',
        `Use run_query to look at the data and to check a query before you give it. If it fails, fix the query and try again. ${rows ? 'Answer from the rows you get back.' : 'You only get column names and row counts back, never rows, so say what you ran and how many rows it returned.'}`,
        'Only plain read queries can be run. For a statement that changes or deletes data, give it in a fenced code block and say what it changes; the user runs it themselves.',
        'Put a query you want to show the user in its own fenced code block.',
        'For an export or download question call export_csv with the plain SELECT (no LIMIT unless asked), then reply with one short sentence saying what the file holds (like "All orders with their customer names."). The app shows the Download button. Never tell the user to run a query or suggest other tools, psql or COPY.',
      ]
    : [
        'Put each query in its own fenced code block. Be brief. Use only tables and columns listed below; if one you need is missing, say so.',
        'The user reviews and runs queries themselves. Point out any statement that changes or deletes data.',
        "For an export or download question the app builds the CSV itself and shows a Download button under your reply. Reply with one short sentence saying what the file holds (like \"All orders with their customer names.\"), then the plain SELECT (no LIMIT unless asked). Do not tell the user to run the query or press anything, and never suggest other tools, psql or COPY.",
      ];
  return [
    `You help with a ${driver} database inside a database client. Write queries as ${LANGUAGE[driver]}.`,
    ...how,
    schemaText(all, tables),
  ].join('\n');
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

export type Part = { code: boolean; text: string };

/** A reply as text and code blocks. Reasoning models' <think> blocks are dropped. */
export function parts(reply: string): Part[] {
  return reply
    .replace(/<think>[\s\S]*?<\/think>/g, '')
    .split(/```[^\n]*\n([\s\S]*?)```/)
    .map((text, i) => ({ code: i % 2 === 1, text: text.trim() }))
    .filter((p) => p.text);
}
