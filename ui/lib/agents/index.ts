// The assistant: a tool-calling loop (tools.ts), and a graph (assistant.ts, on the small runner in graph.ts) for what
// the loop doesn't take. Its calls are normal model calls. To add an agent (a longer job with fixed steps), write its
// graph here and pass its id to api.aiChat, which sends it as the x-agent-id header.
export { toolLoop, type ToolCtx } from './tools';
export { quality, QUALITY_GOAL, QUALITY_ID } from './quality';
export { assistant, type AgentResult, type Ctx, type Intent } from './assistant';
