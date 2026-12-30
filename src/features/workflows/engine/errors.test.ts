import { describe, expect, it } from "vitest";
import {
    ERROR_CODE_MAX_LENGTH,
    ERROR_MESSAGE_MAX_LENGTH,
    GENERIC_ERROR,
    boundNodeError,
    sanitizeErrorText,
} from "@/features/workflows/engine/errors";
import { replayEvents } from "@/features/workflows/engine/replay";
import { fakeHandlers, linear } from "@/features/workflows/engine/test-helpers";
import { runWorkflow } from "@/features/workflows/engine/run-workflow";
import type { WorkflowEvent } from "@/features/workflows/engine/events";
import { NodeExecutionError } from "@/features/workflows/engine/types";

describe("sanitizeErrorText", () => {
    it("keeps ordinary text", () => {
        expect(sanitizeErrorText("The agent isn't available.")).toBe(
            "The agent isn't available.",
        );
    });

    it("returns an empty string for anything that is not text", () => {
        for (const value of [undefined, null, 5, {}, ["x"]]) {
            expect(sanitizeErrorText(value)).toBe("");
        }
    });

    it("cuts long text within the limit and marks the cut", () => {
        const text = sanitizeErrorText("word ".repeat(10_000));
        expect(text.length).toBeLessThanOrEqual(ERROR_MESSAGE_MAX_LENGTH);
        expect(text.endsWith("…")).toBe(true);
    });

    it("never splits a surrogate pair when cutting", () => {
        for (const offset of [0, 1]) {
            const text = sanitizeErrorText(
                "a".repeat(offset) + "😀".repeat(1_000),
                100,
            );
            expect(text.length).toBeLessThanOrEqual(100);
            expect(text.isWellFormed()).toBe(true);
        }
    });

    it("repairs lone surrogates and removes NUL and control characters", () => {
        const text = sanitizeErrorText("a\ud800b\u0000c\u0007d\u001be");
        expect(text).toBe("a\ufffdb c d e");
        expect(text.isWellFormed()).toBe(true);
    });

    it("removes bidirectional overrides, zero-width characters and newlines", () => {
        expect(
            sanitizeErrorText("a\u202Eb\u200Bc\u2028d\ne\r\nf\ufeffg"),
        ).toBe("a b c d e f g");
    });

    it("keeps emoji, combining marks and CJK text", () => {
        const text = "😀 e\u0301 漢字";
        expect(sanitizeErrorText(text)).toBe(text);
    });

    it.each([
        ["a Google API key", `key AIza${"A1b2C3d4E5".repeat(4)} failed`],
        ["a bearer token", "Authorization failed for Bearer abcdef0123456789xyz"],
        ["an assignment", 'request {"api_key": "super-secret-value"} rejected'],
        ["a vendor token", "using sk-abcdefghijklmnop1234"],
        [
            "a JSON web token",
            "token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkw.abcDEF123_-",
        ],
        ["credentials in a URL", "GET https://user:hunter2@example.com/x"],
        ["a long encoded run", `blob ${"Zm9vYmFy".repeat(8)} end`],
    ])("redacts %s", (_name, text) => {
        const result = sanitizeErrorText(text);
        expect(result).toContain("[redacted]");
        expect(result).not.toMatch(/AIza|hunter2|super-secret|eyJhbGci|abcdef0123|abcdefghijklmnop|Zm9vYmFy/);
    });

    it("redacts a secret that straddles the limit before cutting", () => {
        const key = `AIza${"x".repeat(35)}`;
        const text = sanitizeErrorText(`${"a ".repeat(240)}${key}`);
        expect(text).not.toContain("AIza");
    });

    it("handles a very large input quickly", () => {
        const started = performance.now();
        sanitizeErrorText("x ".repeat(5_000_000));
        expect(performance.now() - started).toBeLessThan(1_000);
    });
});

describe("boundNodeError", () => {
    it("keeps a stable code and a clean message", () => {
        expect(
            boundNodeError({ code: "AGENT_NOT_FOUND", message: "Gone." }),
        ).toEqual({ code: "AGENT_NOT_FOUND", message: "Gone." });
    });

    it.each([
        "",
        "lower_case",
        "HAS SPACE",
        "BAD\u0000",
        "X".repeat(ERROR_CODE_MAX_LENGTH + 1),
        "1STARTS_WITH_DIGIT",
        5,
        undefined,
    ])("replaces the unstable code %j", (code) => {
        expect(boundNodeError({ code, message: "Fine." })).toEqual(GENERIC_ERROR);
    });

    it("accepts the longest code", () => {
        const code = "A".repeat(ERROR_CODE_MAX_LENGTH);
        expect(boundNodeError({ code, message: "m" }).code).toBe(code);
    });

    it("uses the generic message when nothing is left of the message", () => {
        expect(boundNodeError({ code: "OK_CODE", message: "\u200B\u0000" })).toEqual({
            code: "OK_CODE",
            message: GENERIC_ERROR.message,
        });
    });

    it("records anything that is not a node error generically", () => {
        expect(boundNodeError(null)).toEqual(GENERIC_ERROR);
    });
});

describe("a failed run with an oversized error", () => {
    it("records a bounded failure that replays", async () => {
        const handlers = fakeHandlers();
        handlers.agent.mockRejectedValue(
            new NodeExecutionError(
                "HUGE",
                `${"😀".repeat(5_000_000)} AIza${"k".repeat(40)}`,
            ),
        );
        const events: WorkflowEvent[] = [];

        const result = await runWorkflow({
            runId: "r1",
            definition: linear,
            input: "hi",
            handlers,
            now: () => new Date(0),
            onEvent: (event) => {
                events.push(event);
            },
        });

        expect(result.status).toBe("failed");
        expect(Buffer.byteLength(JSON.stringify(events))).toBeLessThan(10_000);
        expect(JSON.stringify(events)).not.toContain("AIza");
        expect(replayEvents(events).status).toBe("failed");
    });
});
