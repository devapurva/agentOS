import { describe, expect, it } from "vitest";
import { clampToCodePointLimit } from "@/features/workflows/components/node-inspector";

describe("clampToCodePointLimit", () => {
    it.each([
        ["ASCII", "a"],
        ["BMP Unicode", "漢"],
        ["supplementary-plane Unicode", "😀"],
    ])("accepts 1,000 %s characters", (_kind, character) => {
        const value = character.repeat(1_000);

        expect(clampToCodePointLimit(value, 1_000)).toBe(value);
        expect(Array.from(clampToCodePointLimit(value, 1_000))).toHaveLength(
            1_000,
        );
    });

    it.each([
        ["ASCII", "a"],
        ["BMP Unicode", "漢"],
        ["supplementary-plane Unicode", "😀"],
    ])("clamps over-limit %s input without splitting characters", (_kind, character) => {
        const value = character.repeat(1_001);
        const clamped = clampToCodePointLimit(value, 1_000);

        expect(Array.from(clamped)).toHaveLength(1_000);
        expect(clamped).toBe(character.repeat(1_000));
    });
});
