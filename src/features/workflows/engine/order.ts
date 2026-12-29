import type { WorkflowEdge } from "@/features/workflows/workflows-data";

/** Code unit order. localeCompare would differ between environments. */
export function compareIds(a: string, b: string) {
    return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Topological order that always takes the lowest ID among the ready nodes, so
 * it does not depend on the order of the node or edge arrays. The graph must
 * already be known to be acyclic.
 */
export function getExecutionOrder(
    nodeIds: readonly string[],
    edges: readonly Pick<WorkflowEdge, "source" | "target">[],
) {
    const waitingFor = new Map(nodeIds.map((id) => [id, 0]));
    for (const { target } of edges) {
        waitingFor.set(target, (waitingFor.get(target) ?? 0) + 1);
    }

    const ready = nodeIds.filter((id) => waitingFor.get(id) === 0);
    const order: string[] = [];
    while (ready.length > 0) {
        ready.sort(compareIds);
        const next = ready.shift() as string;
        order.push(next);
        for (const { source, target } of edges) {
            if (source !== next) continue;
            const remaining = (waitingFor.get(target) as number) - 1;
            waitingFor.set(target, remaining);
            if (remaining === 0) ready.push(target);
        }
    }
    return order;
}
