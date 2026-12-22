// Every agent, in one place. To add one: write its graph (graph.ts is the runner, checks.ts a ready-made graph of
// checks), then add an entry to AGENTS and to `graphs`. The id is also sent as the x-agent-id header.
import { analyst, quality, type AgentResult, type Ctx } from './checks';

export type AgentId = 'data-analyst' | 'data-quality'; // also the x-agent-id header's value
export type Agent = { id: AgentId; name: string; blurb: string; goal: string };

/** What the panel shows for each agent. */
export const AGENTS: Agent[] = [
  {
    id: 'data-analyst',
    name: 'Data analyst',
    blurb: 'Plans checks, runs the queries, fixes failures and writes a findings report',
    goal: 'Look through this database and tell me what is in it and anything notable: the biggest tables, how they relate, date ranges, missing or duplicated data, and anything that looks odd.',
  },
  {
    id: 'data-quality',
    name: 'Data quality checker',
    blurb: 'Audits the tables for empty values, duplicates, broken links and odd values, and rates each problem',
    goal: 'Check the data quality of the main tables: empty values where there should be none, duplicate ids, rows that point at nothing, and impossible or inconsistent values.',
  },
];

/** How each agent works. */
export const graphs: Record<AgentId, (ctx: Ctx, goal: string) => Promise<AgentResult>> = {
  'data-analyst': analyst,
  'data-quality': quality,
};

export type { AgentResult, Ctx };
