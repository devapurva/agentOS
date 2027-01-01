/** Simulated tools: pure text functions with no access to anything outside. */
import {
    NodeExecutionError,
    type NodeHandlers,
} from "@/features/workflows/engine/types";

const simulatedTools = {
    uppercase: (input: string) => input.toUpperCase(),
    word_count: (input: string) =>
        String(input.split(/\s+/).filter(Boolean).length),
    sort_lines: (input: string) => input.split("\n").sort().join("\n"),
} satisfies Record<string, (input: string) => string>;

export type SimulatedToolId = keyof typeof simulatedTools;

export const simulatedToolIds = Object.keys(
    simulatedTools,
) as SimulatedToolId[];

function isSimulatedToolId(value: string): value is SimulatedToolId {
    return Object.hasOwn(simulatedTools, value);
}

export const runSimulatedTool: NodeHandlers["tool"] = async ({
    input,
    config: { toolId },
}) => {
    if (!isSimulatedToolId(toolId)) {
        throw new NodeExecutionError("UNKNOWN_TOOL", "This tool is not available.");
    }
    return { output: simulatedTools[toolId](input) };
};
