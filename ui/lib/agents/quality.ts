// The Data quality checker, an agent: a fixed procedure as a graph (graph.ts). Plain model calls only, so it works with
// any model. Code decides the route; the model fills in each step.
//
//   plan → next ─┬→ write → exec ─┬→ next …           (a failed query goes back to write, 3 tries per check)
//                └→ report → end
import { json, sqlOf, type AgentResult, type Ctx, type Result } from './assistant';
import { runGraph, type Node } from './graph';

/** Also the x-agent-id header's value. */
export const QUALITY_ID = 'data-quality';
export const QUALITY_GOAL = 'Check the data quality of the main tables: empty values where there should be none, duplicate ids, rows that point at nothing, and impossible or inconsistent values.';

/** `sharesRows` false: the model only learns how many rows a query returns, never what is in them. */
export type QualityCtx = Pick<Ctx, 'lang' | 'schema' | 'chat' | 'run' | 'begin' | 'finish' | 'stopped'> & { sharesRows: boolean };

type Check = { question: string; status: 'todo' | 'done' | 'failed'; tries: number; sql?: string; result?: Result; error?: string };

const MAX_CHECKS = 10, MAX_TRIES = 3, SHOWN_ROWS = 15;

const PLAN = `You plan a data quality audit. Given a goal and a database, list ${MAX_CHECKS} or fewer short checks, each answerable with ONE read query that finds the rows that break a rule. Cover, for the tables that matter most: empty values in columns that should have them (ids, names, dates, amounts), duplicate values in id-like or unique-looking columns, rows whose foreign key points at nothing, impossible values (negative amounts or quantities, dates in the future or far in the past, end before start), and inconsistent text (stray spaces, mixed case for the same value). Reply with JSON only: {"checks": ["...", "..."]}`;

const COUNTED = 'The query must return how many rows break the rule, as one number.';
const LISTED = 'The query must return one row for each row or value that breaks the rule, and no rows if none do. Do not use COUNT for the result and do not add a row limit.';

const REPORT = 'You write a data quality report for the person who set the goal. Use only the facts in the findings; never invent a number. A check that found 0 bad rows passed. Start with one sentence on the overall health. Then a heading "## Issues" and a list ordered by severity: each item is "**High|Medium|Low · short label:** how many rows or values are affected, in which table and column". High: missing keys, duplicate ids, rows pointing at nothing. Medium: impossible or inconsistent values. Low: cosmetic. Then a heading "## Looks fine" with one line on what was checked and is clean. Then "## Suggested fixes" with at most 3 bullets in words; no SQL that changes data. Say in one line if a check could not be answered.';

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()) : []);

function findings(checks: Check[], sharesRows: boolean): string {
  return checks
    .map((c, i) => {
      const head = `${i + 1}. ${c.question}`;
      if (!c.result) return `${head}\n   Could not be answered: ${c.error ?? 'not run'}`;
      if (!sharesRows) return `${head}\n   Query: ${c.sql}\n   Bad rows found: ${c.result.count}`;
      const r = c.result;
      return `${head}\n   Query: ${c.sql}\n   Columns: ${r.columns.join(', ')}\n   Rows returned: ${r.count}\n   First rows: ${JSON.stringify(r.rows.slice(0, SHOWN_ROWS))}`;
    })
    .join('\n');
}

export function quality(ctx: QualityCtx, goal: string): Promise<AgentResult> {
  const s = { checks: [] as Check[], at: -1, report: '' };
  const cur = () => s.checks[s.at];
  const label = (what: string) => `Check ${s.at + 1} of ${s.checks.length} · ${what}`;
  const check = (question: string): Check => ({ question, status: 'todo', tries: 0 });

  const nodes: Record<string, Node<typeof s>> = {
    async plan() {
      ctx.begin('Planning the checks');
      const out = await ctx.chat(PLAN, `Goal: ${goal}\n\n${ctx.schema}`);
      s.checks = strings(json(out)?.checks).slice(0, MAX_CHECKS).map(check);
      if (!s.checks.length) s.checks = [check(goal)]; // the model sent no list: the goal is the one check
      ctx.finish(`Planned ${s.checks.length} check${s.checks.length === 1 ? '' : 's'}`, s.checks.map((c, i) => `${i + 1}. ${c.question}`).join('\n'));
      return 'next';
    },

    // Plain code. The first check still to do, or on to the report.
    async next() {
      s.at = s.checks.findIndex((c) => c.status === 'todo');
      return s.at < 0 ? 'report' : 'write';
    },

    // The model writes the query; after a failure it sees the error and fixes its own query.
    async write() {
      const c = cur();
      ctx.begin(label(c.error ? `fixing the query (try ${c.tries + 1})` : c.question));
      const retry = c.error ? `\n\nYour previous query:\n${c.sql}\nIt failed with:\n${c.error}\nWrite a corrected query.` : '';
      c.sql = sqlOf(await ctx.chat(
        `You write one read-only ${ctx.lang} query. Reply with the query only: no explanation, no code fence, one statement. Use only the tables and columns listed.`,
        `${ctx.schema}\n\nOverall goal: ${goal}\nThis check: ${c.question}\n${ctx.sharesRows ? COUNTED : LISTED}${retry}`,
      ));
      return 'exec';
    },

    // Plain code. Runs it through the read-only guard; a failure goes back to write.
    async exec() {
      const c = cur();
      c.tries++;
      try {
        c.result = await ctx.run(c.sql ?? '');
        c.status = 'done';
        ctx.finish(label(c.question), `${c.question}\n\n${c.sql}`);
      } catch (e) {
        c.error = e instanceof Error ? e.message : String(e);
        c.status = c.tries >= MAX_TRIES ? 'failed' : 'todo';
        ctx.finish(label(c.status === 'failed' ? `gave up after ${MAX_TRIES} tries` : `query failed (try ${c.tries})`), `${c.sql}\n\n${c.error}`);
      }
      return 'next';
    },

    async report() {
      ctx.begin('Writing the report');
      s.report = (await ctx.chat(REPORT, `Goal: ${goal}\n\nFindings:\n${findings(s.checks, ctx.sharesRows)}`))
        .replace(/<think>[\s\S]*?<\/think>/g, '').trim();
      ctx.finish('Wrote the report');
      return null;
    },
  };

  return runGraph(nodes, 'plan', s, ctx.stopped).then((outcome) => ({
    outcome,
    exports: [],
    text: outcome === 'done'
      ? s.report || 'The model sent no report. Try again.'
      : `${outcome === 'stopped' ? 'Stopped' : 'Gave up'} before the report. ${s.checks.filter((c) => c.status === 'done').length} of ${s.checks.length} checks ran.`,
  }));
}
