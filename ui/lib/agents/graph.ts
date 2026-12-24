// A tiny graph runner, in the spirit of LangGraph: shared state, named nodes, and each node says which node runs next.
// Code decides the route (retries, loops, when to stop); a node may call the model, but the model never picks the route.

/** Does its work on the state and returns the next node's name, or null to end. */
export type Node<S> = (state: S) => Promise<string | null>;

export type Outcome = 'done' | 'stopped' | 'capped';

/**
 * Runs the graph from `start` until a node returns null. `stopped` is asked between nodes (the Stop button);
 * `maxSteps` ends a graph that loops by mistake.
 */
export async function runGraph<S>(nodes: Record<string, Node<S>>, start: string, state: S, stopped: () => boolean, maxSteps = 80): Promise<Outcome> {
  let at: string | null = start;
  for (let n = 0; at; n++) {
    if (stopped()) return 'stopped';
    if (n >= maxSteps) return 'capped';
    const node: Node<S> | undefined = nodes[at];
    if (!node) throw new Error(`The graph has no node "${at}".`);
    at = await node(state);
  }
  return 'done';
}
