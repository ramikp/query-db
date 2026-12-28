// The assistant as a graph (see graph.ts), for what the tool loop (tools.ts) doesn't take: servers without tool support,
// Explain/Optimize/Fix, and drivers nothing is run on. Plain model calls only. Code decides the route; the model fills in each step.
//
//   understand ─┬→ respond                                   answer, change: no data needed, nothing is run
//               └→ next ─┬→ write → exec ─┬→ next …           query, export: one query per check
//                        │                └→ write            a failed query is fixed and retried, 3 tries per check
//                        └→ respond → end
import { runGraph, type Node, type Outcome } from './graph';

export type Result = { columns: string[]; rows: (string | null)[][]; count: string };

/** answer: explain, advise, write SQL. change: the user wants data or structure modified (never run). query: needs data. export: wants a file. */
export type Intent = 'answer' | 'change' | 'query' | 'export';
const INTENTS: Intent[] = ['answer', 'change', 'query', 'export'];

/** What the graph needs from the app, so it stays free of UI state and can be tested alone. */
export type Ctx = {
  lang: string; // the query language, e.g. "PostgreSQL SQL"
  schema: string; // table names and columns
  history: string; // the earlier messages of this chat as text; '' for a new chat
  canRun: boolean; // false: nothing can be run on this connection, so every question is answered in text
  forced?: Intent; // the route is already known (Explain, Optimize, Fix): skip understanding it
  chat: (system: string, user: string) => Promise<string>; // one model call
  run: (sql: string) => Promise<Result>; // read-only; throws with the reason if refused or failed
  exportCsv: (sql: string) => Promise<string>; // runs without a limit and keeps the CSV; resolves to the row count
  begin: (label: string) => void; // a new step, shown as running
  finish: (label: string, detail?: string) => void; // ends the running step
  stopped: () => boolean;
};

type Check = { question: string; status: 'todo' | 'done' | 'failed'; tries: number; export: boolean; sql?: string; result?: Result; error?: string };
type State = { question: string; intent: Intent; checks: Check[]; at: number; answer: string; exports: string[] };

export type AgentResult = { text: string; outcome: Outcome; exports: string[] };

const MAX_CHECKS = 3, MAX_TRIES = 3, SHOWN_ROWS = 15;

/** The step titles: what happened, in plain words. */
const short = (q: string) => (q.length > 70 ? `${q.slice(0, 69)}…` : q);
/** Words that ask for a file; a question without one is answered on screen, never exported. */
export const ASKS_FILE = /\b(export|download|csv|spreadsheet|excel|file)\b/i;

/** A request for a whole-database summary, the only question OVERVIEW is for. */
export const ASKS_OVERVIEW = /\b(summari[sz]e|summary|overview)\b|what('s| is| does)\b.*\b(database|stores?|in here)\b/i;

export const OVERVIEW = [
  'For a summary of what the database stores, give a complete, data-based summary from the point of view of someone who has never seen it. Base it on queries you ran, never on table names alone.',
  'Write: one opening sentence saying what kind of database this is and what it holds; then one section per area (for example Catalog, Customers and staff, Sales), each with a table of Table | Rows | Contents, where Contents names the key columns and what each row is; "How the tables connect" as chains such as Artist → Album → Track from the foreign keys; "Data at a glance" with the real figures you found (date range, totals, distinct countries or categories, top values) in bold; and last a "## Ask next" heading with 3 bullets, each a short question that this data can answer.',
  'Get the figures first, in as few queries as possible and in one round: one query for the row count of every table (SELECT \'A\' AS t, COUNT(*) AS n FROM A UNION ALL SELECT \'B\', COUNT(*) FROM B ...; string literals in single quotes, table names quoted the way this database needs), then one query for the date range, totals and distinct counts of the main date, amount and category columns. Give every run_query a short purpose. If a query fails, fix it and run it again before answering. Never write "not available" in a table: if a result says its rows are kept private, leave out the Rows column and Data at a glance and say in one sentence that figures need "Share result rows" turned on in the AI settings; otherwise leave out any figure you could not find.',
].join(' ');

const rows = (n: string) => `${n} row${n === '1' ? '' : 's'}`;

const ROUTER = [
  "You are the router of an assistant inside a database client. Read the user's latest message, and the earlier conversation if there is one, and reply with JSON only: {\"intent\": \"...\", \"checks\": [\"...\"]}.",
  'intent is one of:',
  '- "answer": explain, advise, or write a query. No data is needed to answer. checks: [].',
  '- "change": the user wants data or structure modified (insert, update, delete, create, drop, alter). checks: [].',
  '- "query": the answer needs data from the database (a count, a list, a lookup, a comparison). checks: 1 to 3 short checks, each answerable with ONE read query.',
  '- "export": the user wants the rows as a file (export, download, CSV). checks: exactly one check that describes the rows.',
  'An overview of what the database stores ("summarize", "what is in here") is a "query": checks are the row count of each table, then the date range and totals of the main date and amount columns, up to 3 checks, each one query that covers many tables (a UNION ALL of counts) or many columns.',
  'A follow-up such as "now by month" continues the earlier request.',
].join('\n');

const EXPORT_HINT = '\nThis is for a CSV export: write a plain SELECT with the columns the user wants and no LIMIT unless they asked for one.';

/** The first {...} in a model's text as JSON; models wrap it in fences or chatter. */
export function json(text: string): any {
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b < a) return null;
  try { return JSON.parse(text.slice(a, b + 1)); } catch { return null; }
}

/** A model's SQL answer without <think> blocks, code fences or a trailing semicolon. */
export function sqlOf(text: string): string {
  const t = text.replace(/<think>[\s\S]*?<\/think>/g, '');
  const fenced = t.match(/```[^\n]*\n([\s\S]*?)```/);
  return (fenced ? fenced[1] : t).trim().replace(/;\s*$/, '');
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()) : []);

const noThink = (t: string) => t.replace(/<think>[\s\S]*?<\/think>/g, '').trim();

/** What was found, as text for the model. Rows are only there if the user shares them. */
function findings(s: State): string {
  return s.checks
    .map((c, i) => {
      const head = `${i + 1}. ${c.question}`;
      if (c.status === 'failed') return `${head}\n   Could not be answered: ${c.error}`;
      if (!c.result) return `${head}\n   Not run.`;
      if (c.export) return `${head}\n   The CSV file was made, with ${c.result.count} rows.`;
      const r = c.result;
      const rows = r.rows.length ? `\n   First rows: ${JSON.stringify(r.rows.slice(0, SHOWN_ROWS))}` : '';
      return `${head}\n   Query: ${c.sql}\n   Columns: ${r.columns.join(', ')}\n   Rows returned: ${r.count}${rows}`;
    })
    .join('\n');
}

export function assistant(ctx: Ctx, question: string): Promise<AgentResult> {
  const s: State = { question, intent: ctx.forced ?? 'answer', checks: [], at: -1, answer: '', exports: [] };
  const cur = () => s.checks[s.at];
  const check = (q: string): Check => ({ question: q, status: 'todo', tries: 0, export: s.intent === 'export' });

  const nodes: Record<string, Node<State>> = {
    // Understand: the model picks the route and, for data questions, lists the checks. Skipped when the route is known.
    async understand() {
      if (!ctx.forced) {
        ctx.begin('Working out what you need');
        const out = json(await ctx.chat(ROUTER, `${ctx.history}Message: ${question}\n\n${ctx.schema}`));
        s.intent = INTENTS.includes(out?.intent) ? out.intent : 'answer'; // unreadable: answering is safe, nothing is run
        if (s.intent === 'export' && !ASKS_FILE.test(question)) s.intent = 'query'; // the router guessed a file the user never asked for
        if (!ctx.canRun && (s.intent === 'query' || s.intent === 'export')) s.intent = 'answer'; // nothing can be run here
        if (s.intent === 'query' || s.intent === 'export') {
          const asked = strings(out?.checks).slice(0, s.intent === 'export' ? 1 : MAX_CHECKS);
          s.checks = (asked.length ? asked : [question]).map(check); // no list: the question is the one check
        }
        const n = s.checks.length;
        ctx.finish(
          s.intent === 'query' ? `Planned ${n} ${n === 1 ? 'query' : 'queries'} to answer this`
            : s.intent === 'export' ? 'Planned a CSV export'
            : s.intent === 'change' ? 'Writing the change for you to review (nothing is run)'
            : 'Answering directly',
          s.checks.map((c, i) => `${i + 1}. ${c.question}`).join('\n') || undefined,
        );
      }
      return s.checks.length ? 'next' : 'respond';
    },

    // Next: plain code. The first check still to do, or on to the answer.
    async next() {
      s.at = s.checks.findIndex((c) => c.status === 'todo');
      return s.at < 0 ? 'respond' : 'write';
    },

    // Write: the model writes the query; after a failure it sees the error and fixes its own query.
    async write() {
      const c = cur();
      ctx.begin(c.error ? `Fixing the query (try ${c.tries + 1} of ${MAX_TRIES}): ${short(c.question)}` : `Writing a query: ${short(c.question)}`);
      const retry = c.error ? `\n\nYour previous query:\n${c.sql}\nIt failed with:\n${c.error}\nWrite a corrected query.` : '';
      c.sql = sqlOf(await ctx.chat(
        `You write one read-only ${ctx.lang} query. Reply with the query only: no explanation, no code fence, one statement. Use only the tables and columns listed.`,
        `${ctx.schema}\n\n${ctx.history}User's message: ${question}\nThis check: ${c.question}${c.export ? EXPORT_HINT : ''}${retry}`,
      ));
      return 'exec';
    },

    // Exec: plain code. Runs it through the read-only guard (an export keeps the whole CSV); a failure goes back to write.
    async exec() {
      const c = cur();
      c.tries++;
      ctx.finish(`${c.export ? 'Making the file' : 'Running'}: ${short(c.question)}`, c.sql); // same step, now running
      try {
        if (c.export) {
          c.result = { columns: [], rows: [], count: await ctx.exportCsv(c.sql ?? '') };
          if (!s.exports.includes(c.sql ?? '')) s.exports.push(c.sql ?? '');
        } else {
          c.result = await ctx.run(c.sql ?? '');
        }
        c.status = 'done';
        c.error = undefined;
        const n = c.result.count;
        ctx.finish(c.export ? `CSV ready, ${rows(n)}: ${short(c.question)}` : `${short(c.question)} · ${rows(n)}`, `${c.question}\n\n${c.sql}`);
      } catch (e) {
        c.error = e instanceof Error ? e.message : String(e);
        c.status = c.tries >= MAX_TRIES ? 'failed' : 'todo';
        ctx.finish(c.status === 'failed' ? `Couldn't get this working after ${MAX_TRIES} tries: ${short(c.question)}` : `That query failed, trying again: ${short(c.question)}`, `${c.sql}\n\n${c.error}`);
      }
      return 'next';
    },

    // Respond: the model writes the reply from the question, the history and whatever the queries found.
    async respond() {
      ctx.begin('Writing the answer');
      const base = `You are the assistant inside a database client, for a database that uses ${ctx.lang}. Be brief.`;
      let system: string, user: string;
      if (s.intent === 'query') {
        system = `${base} Answer the user's question from the findings of the queries already run. Use only facts in the findings; never invent a number. Do not show the SQL unless the user asked for it: the app shows each query. If a check could not be answered, say so and give the query you would use in a fenced code block. If a finding lists no rows, only its row count is known.${ASKS_OVERVIEW.test(question) ? ` ${OVERVIEW}` : ''}`;
        user = `${ctx.history}Question: ${question}\n\nFindings:\n${findings(s)}`;
      } else if (s.intent === 'export') {
        system = `${base} The user asked for a file. If the findings say the CSV file was made, reply with one short sentence saying what the file holds (like "All orders with their customer names."); the app shows a Download button. Never tell the user to run a query or suggest other tools. If it could not be made, say why in one sentence.`;
        user = `${ctx.history}Question: ${question}\n\nFindings:\n${findings(s)}`;
      } else {
        system = [
          base,
          'Use only the tables and columns listed; if one you need is missing, say so.',
          'Put each query in its own fenced code block; the user runs a query with the Run button under it.',
          ctx.canRun ? '' : 'Nothing is run for the user on this connection.',
          'Point out any statement that changes or deletes data and say exactly what it changes. You never run those.',
          s.intent === 'change' ? 'The user wants to change data or structure: write the statement and say what it will do, nothing more.' : '',
        ].filter(Boolean).join(' ') + `\n\n${ctx.schema}`;
        user = `${ctx.history}${question}`;
      }
      s.answer = noThink(await ctx.chat(system, user));
      ctx.finish('Answer ready');
      return null;
    },
  };

  // What was done so far, for a graph that was stopped or ran out of steps.
  const partial = (why: string) => {
    const done = s.checks.filter((c) => c.status === 'done');
    return `${why} ${done.length} of ${s.checks.length} checks ran.`;
  };

  return runGraph(nodes, 'understand', s, ctx.stopped).then((outcome) => ({
    outcome,
    exports: s.exports,
    text: outcome === 'done' ? s.answer : partial(outcome === 'stopped' ? 'Stopped before the answer.' : 'Gave up before the answer: the graph ran too long.'),
  }));
}
