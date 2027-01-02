import { describe, expect, it } from "vitest";
import { ENGINE_MAX_TEXT_LENGTH } from "@/features/workflows/engine/types";
import { checkRunInput } from "@/features/workflows/engine/readiness";
import {
    RUN_INPUT_MAX_LENGTH,
    buildStartRequest,
    describeProblem,
    getRunStage,
    isTerminalStatus,
    validateRunInput,
} from "@/features/workflows/run/run-data";

describe("run input validation", () => {
    it("uses the engine's limit", () => {
        expect(RUN_INPUT_MAX_LENGTH).toBe(ENGINE_MAX_TEXT_LENGTH);
    });

    it.each([
        ["empty", ""],
        ["ordinary", "Summarise this."],
        ["at the limit", "x".repeat(RUN_INPUT_MAX_LENGTH)],
        ["emoji and CJK", "😀 漢字 e\u0301"],
    ])("accepts %s input", (_name, input) => {
        expect(validateRunInput(input)).toBeNull();
    });

    it.each([
        ["too long", "x".repeat(RUN_INPUT_MAX_LENGTH + 1)],
        ["a lone surrogate", "bad \ud800"],
        ["a NUL character", "bad \u0000"],
    ])("rejects input that is %s", (_name, input) => {
        expect(validateRunInput(input)).toEqual(expect.any(String));
    });

    it("agrees with the engine's own rule for every case above", () => {
        for (const input of [
            "",
            "ok",
            "x".repeat(RUN_INPUT_MAX_LENGTH),
            "x".repeat(RUN_INPUT_MAX_LENGTH + 1),
            "\ud800",
            "\u0000",
            "😀",
        ]) {
            expect(validateRunInput(input) === null).toBe(
                checkRunInput(input) === null,
            );
        }
    });
});

describe("buildStartRequest", () => {
    it("carries the revision, the key and the input, and nothing else", () => {
        expect(buildStartRequest("hello", 7, "key")).toEqual({
            expectedRevision: 7,
            idempotencyKey: "key",
            input: "hello",
        });
    });
});

describe("describeProblem", () => {
    it("words known codes without using the server's text", () => {
        expect(
            describeProblem({ httpStatus: 503, code: "EXECUTION_DISABLED", issues: [] }),
        ).toMatch(/isn't available yet/);
    });

    it("gives a generic message for an unknown code, never the server's", () => {
        expect(
            describeProblem({ httpStatus: 500, code: "SQL_STATE_XX000", issues: [] }),
        ).not.toMatch(/XX000/);
        expect(
            describeProblem({ httpStatus: 400, code: "WHAT", issues: [] }),
        ).toBe("The request could not be completed.");
    });
});

describe("isTerminalStatus", () => {
    it.each([
        ["running", false],
        // Paused is not over: it can be resumed, and holds its workflow.
        ["paused", false],
        ["succeeded", true],
        ["failed", true],
        ["cancelled", true],
    ] as const)("%s -> %s", (status, terminal) => {
        expect(isTerminalStatus(status)).toBe(terminal);
    });
});

describe("getRunStage", () => {
    const base = {
        status: "running" as const,
        pauseReason: null,
        waitingNodeId: null,
        approvalDecision: null,
        pauseRequestedAt: null,
    };

    it.each([
        [{}, { kind: "running", pauseRequested: false }],
        [
            { pauseRequestedAt: "2026-01-01T00:00:00.000Z" },
            { kind: "running", pauseRequested: true },
        ],
        [
            { status: "paused", pauseReason: "manual" },
            { kind: "paused" },
        ],
        [
            { status: "paused", pauseReason: "approval", waitingNodeId: "ok" },
            { kind: "awaiting_approval", nodeId: "ok" },
        ],
        [
            {
                status: "paused",
                pauseReason: "approval",
                waitingNodeId: "ok",
                approvalDecision: "rejected",
            },
            { kind: "approval_decided", nodeId: "ok", decision: "rejected" },
        ],
        [{ status: "succeeded" }, { kind: "ended" }],
        [{ status: "failed" }, { kind: "ended" }],
        [{ status: "cancelled" }, { kind: "ended" }],
    ] as const)("%j -> %j", (override, stage) => {
        expect(getRunStage({ ...base, ...override })).toEqual(stage);
    });
});
