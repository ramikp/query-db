// The assistant's main path: one tool-calling loop. The model answers straight away, or asks for a tool (run_query,
// export_csv, describe_table) and answers from what comes back. Servers without tool support use the graph in assistant.ts.
import type { AiMessage } from '../api';
import { ASKS_FILE, ASKS_OVERVIEW, OVERVIEW, type AgentResult, type Ctx } from './assistant';

/** `turn`: one model call that may ask for tools; no `tools` means it must answer in text. */
export type ToolCtx = Ctx & {
  turn: (messages: object[], tools?: object[]) => Promise<AiMessage>;
  describe: (table: string) => Promise<string>; // the table's columns, as schemaText shows them; throws if there's no such table
};

const MAX_ROUNDS = 8; // model calls per question; the last one has no tools, so it must answer

const fn = (name: string, description: string, arg = 'sql', about = 'One query, no trailing semicolon.') => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties: { [arg]: { type: 'string', description: about }, ...(arg === 'sql' ? { purpose: { type: 'string', description: 'What this query finds, in 2 to 6 words, for example "Row count of every table".' } } : {}) }, required: [arg] } },
});

export const TOOLS = [
  fn('run_query', 'Run one read-only query on the connected database. Returns the columns, the first rows and the row count, or the error. Anything that is not a plain read is refused.'),
  fn('export_csv', 'Make a CSV file of every row a read-only query returns. The app shows the user a Download button; you get back only the row count.'),
  fn('describe_table', 'Get the columns and types of one table. Use it for a listed table whose columns are not shown.', 'table', 'A table name from the Tables list.'),
];

const system = (ctx: Ctx, question: string) => [
  `You are the assistant inside a database client, for a database that uses ${ctx.lang}. Be brief.`,
  'Use only the tables listed under Tables. If the columns of one you need are not shown, call describe_table first; never guess a column. If no table fits, say so.',
  'If the answer needs data from the database, call run_query, then answer from what it returns; never invent a number. If a query fails, fix it and call again. Ask for several queries at once when they do not depend on each other.',
  'Otherwise (explaining, advising, writing a query) answer directly without tools.',
  ASKS_OVERVIEW.test(question) ? OVERVIEW : '',
  ASKS_FILE.test(question) ? 'The user asked for a file: call export_csv with a plain SELECT (no LIMIT unless asked), then reply with one short sentence saying what the file holds. Never suggest other tools.' : 'Answer on screen; there is no file tool.',
  'Do not show the SQL you ran unless asked: the app shows it. Put each query you give the user in its own fenced code block; the user runs it with the Run button under it.',
  'Never run a statement that changes or deletes data: write it for the user and say exactly what it changes.',
].filter(Boolean).join(' ') + `\n\n${ctx.schema}`;

async function describe(ctx: ToolCtx, table: string): Promise<string> {
  ctx.finish(table ? `Reading columns of ${table}` : 'Reading columns');
  try {
    if (!table) throw new Error('this tool needs {"table": "..."}.');
    const columns = await ctx.describe(table);
    ctx.finish(`Read columns of ${table}`, columns);
    return columns;
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    ctx.finish(`Couldn't read columns of ${table || 'a table'}`, why);
    return `Error: ${why}`;
  }
}

/** Runs one tool call, showing it as the running step. Returns what the model reads. */
async function runTool(ctx: ToolCtx, name: string, args: string, exports: string[]): Promise<string> {
  let input: { sql?: unknown; table?: unknown; purpose?: unknown } = {};
  try { input = JSON.parse(args) ?? {}; } catch { /* reported below */ }
  if (name === 'describe_table') return describe(ctx, String(input.table ?? '').trim());
  const sql = String(input.sql ?? '').trim().replace(/;\s*$/, '');
  const isExport = name === 'export_csv';
  if (!isExport && name !== 'run_query') {
    ctx.finish(`Unknown tool: ${name}`);
    return `Error: there is no tool "${name}".`;
  }
  if (!sql) {
    ctx.finish('Query skipped', 'No query given');
    return 'Error: this tool needs {"sql": "..."}.';
  }
  const purpose = String(input.purpose ?? '').trim().slice(0, 60);
  ctx.finish(isExport ? 'Making the file' : purpose || 'Running a query', sql);
  try {
    if (isExport) {
      const n = await ctx.exportCsv(sql);
      if (!exports.includes(sql)) exports.push(sql);
      ctx.finish(`CSV ready, ${n} row${n === '1' ? '' : 's'}`, sql);
      return `Done. The file has ${n} rows; the user sees a Download button.`;
    }
    const r = await ctx.run(sql);
    ctx.finish(`${purpose || 'Ran query'} · ${r.count} row${r.count === '1' ? '' : 's'}`, sql);
    const note = !r.rows.length && r.count !== '0' ? 'Rows are kept private; only the columns and row count are known.'
      : String(r.rows.length) !== r.count ? `Only the first ${r.rows.length} rows are shown.` : undefined;
    return JSON.stringify({ columns: r.columns, rows: r.rows, rowCount: r.count, note });
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    ctx.finish(isExport ? 'CSV export failed' : 'Query failed', `${sql}\n\n${why}`);
    return `Error: ${why}`;
  }
}

/** Answers `question`, or returns null if the server rejects tools, so the graph can answer instead. */
export async function toolLoop(ctx: ToolCtx, question: string): Promise<AgentResult | null> {
  const msgs: object[] = [{ role: 'system', content: system(ctx, question) }, { role: 'user', content: `${ctx.history}${question}` }];
  const exports: string[] = [];
  let ran = 0;
  const tools = ASKS_FILE.test(question) ? TOOLS : TOOLS.filter((t) => t.function.name !== 'export_csv'); // no file unless asked for
  const stopped = (): AgentResult => ({ outcome: 'stopped', exports, text: `Stopped before the answer. ${ran} ${ran === 1 ? 'query' : 'queries'} ran.` });

  for (let round = 0; round < MAX_ROUNDS; round++) {
    if (ctx.stopped()) return stopped();
    ctx.begin('Thinking');
    let m: AiMessage;
    try {
      m = await ctx.turn(msgs, round < MAX_ROUNDS - 1 ? tools : undefined);
    } catch (e) {
      if (round === 0 && /tool|function/i.test(e instanceof Error ? e.message : String(e))) return null;
      throw e;
    }
    const calls = round < MAX_ROUNDS - 1 ? (m.tool_calls ?? []) : [];
    if (!calls.length) {
      ctx.finish('Answer ready');
      return { outcome: 'done', exports, text: (m.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim() };
    }
    msgs.push({ role: 'assistant', content: m.content, tool_calls: calls });
    for (const [i, c] of calls.entries()) {
      if (ctx.stopped()) return stopped();
      if (i) ctx.begin('Working'); // the first one takes over the "Thinking" step
      const refused = c.function.name === 'export_csv' && !tools.some((t) => t.function.name === 'export_csv'); // a model can call a tool it was not given
      msgs.push({ role: 'tool', tool_call_id: c.id, content: refused ? 'Error: no file was asked for. Use run_query and answer on screen.' : await runTool(ctx, c.function.name, c.function.arguments, exports) });
      if (c.function.name !== 'describe_table') ran++;
    }
  }
  return { outcome: 'capped', exports, text: '' }; // not reached: the last round takes no tool calls
}
