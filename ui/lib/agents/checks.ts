// The agents that work through a list of checks, as a graph (see graph.ts): the Data analyst and the Data quality checker.
// They share the graph and differ in their prompts. Plain model calls only: they work with any model, tool calling or not.
//
//   plan → next ─┬→ write → exec ─┬→ next …           (a failed query goes back to write, 3 tries per check)
//                └→ review ─┬→ next                   (the model asks for up to 2 more checks, once)
//                           └→ report → end
import { runGraph, type Node, type Outcome } from './graph';

export type Result = { columns: string[]; rows: (string | null)[][]; count: string };

/** What the graph needs from the app, so it stays free of UI state and can be tested alone. */
export type Ctx = {
  lang: string; // the query language, e.g. "PostgreSQL SQL"
  schema: string; // table names and columns
  chat: (system: string, user: string) => Promise<string>; // one model call
  run: (sql: string) => Promise<Result>; // read-only; throws with the reason if refused or failed
  begin: (label: string) => void; // a new step, shown as running
  finish: (label: string, detail?: string) => void; // ends the running step
  stopped: () => boolean;
};

type Check = { question: string; status: 'todo' | 'done' | 'failed'; tries: number; sql?: string; result?: Result; error?: string };
type State = { goal: string; checks: Check[]; at: number; reviews: number; report: string };

export type AgentResult = { text: string; outcome: Outcome };

const MAX_TRIES = 3, SHOWN_ROWS = 15;

/** What makes one agent differ from another. `max`: checks it plans; `review`: whether the findings get a second look. */
type Config = { max: number; plan: string; hint: string; report: string; review: boolean };

const ANALYST: Config = {
  max: 8,
  review: true,
  plan: 'You plan the work of a data analyst. Given a goal and a database, list {max} or fewer short checks, each answerable with ONE read query. Cover size, relationships, date ranges, missing or duplicated data and anything odd, as far as the goal asks. Reply with JSON only: {"checks": ["...", "..."]}',
  hint: '',
  report: 'You write the final report of a data analyst, for the person who set the goal. Use only the facts in the findings; never invent a number. Start with one sentence that sums it up. Then a heading "## Findings" and a list: each item is "**Short label:** the number or fact, and what it means (table name)". Then a heading "## Worth checking" with at most 3 bullets. Say in one line if a check could not be answered. Be brief and do not include SQL. If a finding lists no rows, rely on its row count.',
};

const QUALITY: Config = {
  max: 10,
  review: false,
  plan: 'You plan a data quality audit. Given a goal and a database, list {max} or fewer short checks, each answerable with ONE read query that counts the rows that break a rule. Cover, for the tables that matter most: empty values in columns that should have them (ids, names, dates, amounts), duplicate values in id-like or unique-looking columns, rows whose foreign key points at nothing, impossible values (negative amounts or quantities, dates in the future or far in the past, end before start), and inconsistent text (stray spaces, mixed case for the same value). Reply with JSON only: {"checks": ["...", "..."]}',
  hint: '\nThe query must return how many rows break the rule, as one number, and may also return up to 5 example values.',
  report: 'You write a data quality report for the person who set the goal. Use only the facts in the findings; never invent a number. A check that counted 0 bad rows passed. Start with one sentence on the overall health. Then a heading "## Issues" and a list ordered by severity: each item is "**High|Medium|Low · short label:** how many rows or values are affected, in which table and column". High: missing keys, duplicate ids, rows pointing at nothing. Medium: impossible or inconsistent values. Low: cosmetic. Then a heading "## Looks fine" with one line on what was checked and is clean. Then "## Suggested fixes" with at most 3 bullets in words; no SQL that changes data. Say in one line if a check could not be answered. If a finding lists no rows, rely on its row count.',
};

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

/** What was found, as text for the model. Rows are only there if the user shares them. */
function findings(s: State): string {
  return s.checks
    .map((c, i) => {
      const head = `${i + 1}. ${c.question}`;
      if (c.status === 'failed') return `${head}\n   Could not be answered: ${c.error}`;
      if (!c.result) return `${head}\n   Not run.`;
      const r = c.result;
      const rows = r.rows.length ? `\n   First rows: ${JSON.stringify(r.rows.slice(0, SHOWN_ROWS))}` : '';
      return `${head}\n   Query: ${c.sql}\n   Columns: ${r.columns.join(', ')}\n   Rows returned: ${r.count}${rows}`;
    })
    .join('\n');
}

function run(cfg: Config, ctx: Ctx, goal: string): Promise<AgentResult> {
  const s: State = { goal, checks: [], at: -1, reviews: 0, report: '' };
  const cur = () => s.checks[s.at];
  const label = (c: Check, what: string) => `Check ${s.checks.indexOf(c) + 1} of ${s.checks.length} · ${what}`;

  const nodes: Record<string, Node<State>> = {
    // Plan: the model lists the checks.
    async plan() {
      ctx.begin('Planning the checks');
      const out = await ctx.chat(
        cfg.plan.replace('{max}', String(cfg.max)),
        `Goal: ${goal}\n\n${ctx.schema}`,
      );
      s.checks = (strings(json(out)?.checks).slice(0, cfg.max)).map((question) => ({ question, status: 'todo', tries: 0 }));
      if (!s.checks.length) s.checks = [{ question: goal, status: 'todo', tries: 0 }]; // the model sent no list: the goal is the one check
      ctx.finish(`Planned ${s.checks.length} check${s.checks.length === 1 ? '' : 's'}`, s.checks.map((c, i) => `${i + 1}. ${c.question}`).join('\n'));
      return 'next';
    },

    // Next: plain code. The first check still to do, or on to the review.
    async next() {
      s.at = s.checks.findIndex((c) => c.status === 'todo');
      return s.at < 0 ? 'review' : 'write';
    },

    // Write: the model writes the query; after a failure it sees the error and fixes its own query.
    async write() {
      const c = cur();
      ctx.begin(label(c, c.error ? `fixing the query (try ${c.tries + 1})` : c.question));
      const retry = c.error ? `\n\nYour previous query:\n${c.sql}\nIt failed with:\n${c.error}\nWrite a corrected query.` : '';
      c.sql = sqlOf(await ctx.chat(
        `You write one read-only ${ctx.lang} query. Reply with the query only: no explanation, no code fence, one statement. Use only the tables and columns listed.`,
        `${ctx.schema}\n\nOverall goal: ${goal}\nThis check: ${c.question}${cfg.hint}${retry}`,
      ));
      return 'exec';
    },

    // Exec: plain code. Runs it through the read-only guard; a failure goes back to write, up to 3 tries.
    async exec() {
      const c = cur();
      c.tries++;
      try {
        c.result = await ctx.run(c.sql ?? '');
        c.status = 'done';
        c.error = undefined;
        ctx.finish(label(c, `${c.result.count} row${c.result.count === '1' ? '' : 's'}`), `${c.question}\n\n${c.sql}`);
      } catch (e) {
        c.error = e instanceof Error ? e.message : String(e);
        c.status = c.tries >= MAX_TRIES ? 'failed' : 'todo';
        ctx.finish(label(c, c.status === 'failed' ? 'gave up after 3 tries' : `query failed (try ${c.tries})`), `${c.sql}\n\n${c.error}`);
      }
      return 'next';
    },

    // Review: once, the model says whether the findings answer the goal, and may add up to 2 checks.
    async review() {
      if (!cfg.review || s.reviews++ > 0 || s.checks.every((c) => c.status === 'failed')) return 'report';
      ctx.begin('Reviewing the findings');
      const out = json(await ctx.chat(
        `You review a data analyst's findings against the goal. Reply with JSON only: {"enough": true} if they answer it, else {"enough": false, "more": ["...", "..."]} with at most 2 new short checks, each answerable with one read query.`,
        `Goal: ${goal}\n\nFindings so far:\n${findings(s)}`,
      ));
      const more = out?.enough === false ? strings(out.more).slice(0, Math.max(0, Math.min(2, cfg.max + 2 - s.checks.length))) : [];
      s.checks.push(...more.map((question): Check => ({ question, status: 'todo', tries: 0 })));
      ctx.finish(more.length ? `Added ${more.length} more check${more.length === 1 ? '' : 's'}` : 'Reviewed the findings', more.join('\n') || undefined);
      return more.length ? 'next' : 'report';
    },

    // Report: the model writes it from the recorded findings only.
    async report() {
      ctx.begin('Writing the report');
      s.report = (await ctx.chat(
        cfg.report,
        `Goal: ${goal}\n\nFindings:\n${findings(s)}`,
      )).replace(/<think>[\s\S]*?<\/think>/g, '').trim();
      ctx.finish('Wrote the report');
      return null;
    },
  };

  // What was done so far, for a graph that was stopped or ran out of steps.
  const partial = (why: string) => {
    const done = s.checks.filter((c) => c.status === 'done');
    return `${why} ${done.length} of ${s.checks.length} checks ran${done.length ? ':' : '.'}\n\n` +
      done.map((c) => `- **${c.question}** ${c.result?.count} row${c.result?.count === '1' ? '' : 's'}`).join('\n');
  };

  return runGraph(nodes, 'plan', s, ctx.stopped).then((outcome) => ({
    outcome,
    text: outcome === 'done' ? s.report || 'The model sent no report. Try again.' : partial(outcome === 'stopped' ? 'Stopped before the report.' : 'Gave up before the report: the graph ran too long.'),
  }));
}

export const analyst = (ctx: Ctx, goal: string) => run(ANALYST, ctx, goal);
export const quality = (ctx: Ctx, goal: string) => run(QUALITY, ctx, goal);
