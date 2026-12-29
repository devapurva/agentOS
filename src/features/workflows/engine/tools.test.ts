import { describe, expect, it } from "vitest";
import {
    runSimulatedTool,
    simulatedToolIds,
} from "@/features/workflows/engine/tools";

const use = (toolId: string, input: string) =>
    runSimulatedTool(
        { runId: "run-1", nodeId: "t", input, config: { toolId } },
        { signal: new AbortController().signal },
    );

describe("simulated tools", () => {
    it.each([
        ["uppercase", "Hello", "HELLO"],
        ["word_count", "  one two\n three ", "3"],
        ["word_count", "", "0"],
        ["sort_lines", "b\na\nB", "B\na\nb"],
    ])("%s", async (toolId, input, output) => {
        expect(await use(toolId, input)).toEqual({ output });
    });

    it("refuses tools it does not have", async () => {
        expect(simulatedToolIds).toHaveLength(3);
        await expect(use("toString", "a")).rejects.toMatchObject({
            code: "UNKNOWN_TOOL",
        });
    });
});
