import { describe, expect, it, vi } from "vitest";
import { handlerResultSchema } from "@/features/workflows/engine/events";
import { runSimulatedTool } from "@/features/workflows/engine/tools";
import {
    clock,
    linear,
    run,
    trace,
} from "@/features/workflows/engine/test-helpers";
import { ENGINE_MAX_TEXT_LENGTH } from "@/features/workflows/engine/types";
import { isStorableText } from "@/features/workflows/workflows-schema";
import {
    STUB_AGENT_PREFIX,
    createStubHandlers,
    runStubAgent,
} from "@/features/workflows/workflows-run-handlers";

const AGENT_ID = "c1111111-1111-4111-8111-111111111111";

const ask = (input: string, signal = new AbortController().signal) =>
    runStubAgent(
        { runId: "run-1", nodeId: "ai", input, config: { agentId: AGENT_ID } },
        { signal },
    );

describe("createStubHandlers", () => {
    it("provides exactly the handlers the engine takes", () => {
        const handlers = createStubHandlers();
        expect(Object.keys(handlers).sort()).toEqual(["agent", "tool"]);
        expect(handlers.agent).toBe(runStubAgent);
    });

    it("reuses the simulated tools instead of copying them", () => {
        expect(createStubHandlers().tool).toBe(runSimulatedTool);
    });
});

describe("the simulated agent", () => {
    it("answers the same input the same way", async () => {
        const first = await ask("Hello");
        expect(first).toEqual({
            output: `${STUB_AGENT_PREFIX}Hello`,
            usage: null,
        });
        expect(await ask("Hello")).toEqual(first);
    });

    it("returns a result the engine accepts", async () => {
        for (const input of ["", "text", "😀 \n\u2028", "x".repeat(20_000)]) {
            expect(handlerResultSchema.safeParse(await ask(input)).success).toBe(
                true,
            );
        }
    });

    it("does not depend on the agent configuration or the run", async () => {
        const other = await runStubAgent(
            {
                runId: "another",
                nodeId: "elsewhere",
                input: "Hello",
                config: { agentId: "d1111111-1111-4111-8111-111111111111" },
            },
            { signal: new AbortController().signal },
        );
        expect(other).toEqual(await ask("Hello"));
    });

    it("keeps its output within the engine's limit", async () => {
        const room = ENGINE_MAX_TEXT_LENGTH - STUB_AGENT_PREFIX.length;
        const exact = await ask("a".repeat(room));
        expect(exact.output).toHaveLength(ENGINE_MAX_TEXT_LENGTH);
        expect(exact.output.endsWith("a")).toBe(true);

        const cut = await ask("a".repeat(room + 1));
        expect(cut.output).toBe(STUB_AGENT_PREFIX + "a".repeat(room));
        expect((await ask("a".repeat(ENGINE_MAX_TEXT_LENGTH))).output).toHaveLength(
            ENGINE_MAX_TEXT_LENGTH,
        );
    });

    it("never cuts a character in half", async () => {
        const room = ENGINE_MAX_TEXT_LENGTH - STUB_AGENT_PREFIX.length;
        // One unit of room is left for a character that takes two.
        const { output } = await ask("a".repeat(room - 1) + "😀😀");
        expect(isStorableText(output)).toBe(true);
        expect(output).toHaveLength(ENGINE_MAX_TEXT_LENGTH - 1);
        expect(output.endsWith("a")).toBe(true);

        const fits = await ask("a".repeat(room - 2) + "😀");
        expect(fits.output).toHaveLength(ENGINE_MAX_TEXT_LENGTH);
        expect(fits.output.endsWith("😀")).toBe(true);
    });

    it("produces storable text from storable input", async () => {
        const { output } = await ask("😀".repeat(9_000));
        expect(isStorableText(output)).toBe(true);
        expect(output.length).toBeLessThanOrEqual(ENGINE_MAX_TEXT_LENGTH);
    });

    it("refuses to work once aborted, with the signal's reason", async () => {
        const controller = new AbortController();
        const reason = new DOMException("stop", "AbortError");
        controller.abort(reason);
        await expect(ask("Hello", controller.signal)).rejects.toBe(reason);
    });

    it("answers at once without waiting on the signal", async () => {
        const controller = new AbortController();
        const addListener = vi.spyOn(controller.signal, "addEventListener");
        await ask("Hello", controller.signal);
        expect(addListener).not.toHaveBeenCalled();
    });
});

describe("with the engine", () => {
    it("runs a workflow end to end and reproducibly", async () => {
        const first = await run({
            handlers: createStubHandlers(),
            input: "hi",
            now: clock(),
        });
        const second = await run({
            handlers: createStubHandlers(),
            input: "hi",
            now: clock(),
        });
        expect(first.result).toEqual({
            status: "succeeded",
            outputs: [
                {
                    nodeId: "out",
                    output: `${STUB_AGENT_PREFIX.toUpperCase()}HI`,
                },
            ],
        });
        expect(first.events).toEqual(second.events);
        expect(trace(first.events)).toContain("node.completed:ai");
    });

    it("fails with RUN_CANCELLED when the run is aborted before it starts", async () => {
        const controller = new AbortController();
        const handlers = createStubHandlers();
        controller.abort();
        const { result } = await run({
            handlers,
            signal: controller.signal,
            definition: linear,
        });
        expect(result).toMatchObject({
            status: "failed",
            failure: { error: { code: "RUN_CANCELLED" } },
        });
    });
});

it("depends on no provider, database or framework", async () => {
    const { readFileSync } = await import("node:fs");
    const code = readFileSync(
        `${import.meta.dirname}/workflows-run-handlers.ts`,
        "utf8",
    );
    const imports = [...code.matchAll(/from\s+"([^"]+)"/g)].map(
        ([, specifier]) => specifier,
    );
    expect(imports.sort()).toEqual([
        "@/features/workflows/engine/tools",
        "@/features/workflows/engine/types",
    ]);
    expect(code).not.toMatch(/server-only|process\.env|fetch\(/);
});
