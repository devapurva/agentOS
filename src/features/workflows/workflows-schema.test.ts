import { describe, expect, it } from "vitest";
import {
    WORKFLOW_MAX_NODES,
    createEmptyDefinition,
    getNextNodeLabel,
    workflowNodeTypes,
    type WorkflowDefinition,
} from "@/features/workflows/workflows-data";
import {
    createWorkflowSchema,
    UNSUPPORTED_TEXT_MESSAGE,
    saveWorkflowSchema,
    workflowDefinitionSchema,
} from "@/features/workflows/workflows-schema";

const ID = "e1111111-1111-4111-8111-111111111111";

const node = (id: string, type: string = "agent") => ({
    id,
    type,
    position: { x: 10, y: -20.5 },
    data: { label: `Node ${id}` },
});

const valid = {
    schemaVersion: 1,
    nodes: [node("a", "input"), node("b", "condition"), node("c", "output")],
    edges: [
        { id: "e1", source: "a", target: "b" },
        { id: "e2", source: "b", target: "c", sourceHandle: "true" },
    ],
};

const accepts = (value: unknown) =>
    workflowDefinitionSchema.safeParse(value).success;

describe("workflowDefinitionSchema", () => {
    it("accepts a complete definition unchanged", () => {
        expect(workflowDefinitionSchema.parse(valid)).toEqual(valid);
    });

    it("accepts incomplete drafts", () => {
        expect(accepts(createEmptyDefinition())).toBe(true);
        expect(accepts({ ...valid, edges: [] })).toBe(true);
        expect(accepts({ ...valid, nodes: [node("x", "tool")], edges: [] })).toBe(
            true,
        );
    });

    it("accepts every supported node type", () => {
        expect(
            accepts({
                ...valid,
                nodes: workflowNodeTypes.map((type) => node(type, type)),
                edges: [],
            }),
        ).toBe(true);
    });

    const withNode = (change: object) => ({
        ...valid,
        nodes: [{ ...node("a"), ...change }],
        edges: [],
    });
    const withEdges = (...edges: object[]) => ({ ...valid, edges });

    it.each<[string, unknown]>([
        ["null", null],
        ["an array", []],
        ["a missing node list", { schemaVersion: 1, edges: [] }],
        ["another schema version", { ...valid, schemaVersion: 2 }],
        ["an unknown top-level key", { ...valid, extra: true }],
        ["an unsupported node type", withNode({ type: "loop" })],
        ["a missing position", withNode({ position: undefined })],
        ["a text coordinate", withNode({ position: { x: "1", y: 0 } })],
        ["a NaN coordinate", withNode({ position: { x: Number.NaN, y: 0 } })],
        ["an infinite coordinate", withNode({ position: { x: 0, y: Infinity } })],
        ["a blank label", withNode({ data: { label: "  " } })],
        ["unknown node data", withNode({ data: { label: "A", secret: 1 } })],
        ["an empty node ID", withNode({ id: "" })],
        ["duplicate node IDs", { ...valid, nodes: [node("a"), node("a")], edges: [] }],
        [
            "duplicate edge IDs",
            withEdges(valid.edges[0], { ...valid.edges[1], id: "e1" }),
        ],
        ["a missing source", withEdges({ id: "e", source: "gone", target: "b" })],
        ["a missing target", withEdges({ id: "e", source: "a", target: "gone" })],
        [
            "an unknown branch",
            withEdges({ id: "e", source: "b", target: "c", sourceHandle: "maybe" }),
        ],
        [
            "a condition edge without a branch",
            withEdges({ id: "e", source: "b", target: "c" }),
        ],
        [
            "a cycle",
            {
                ...valid,
                nodes: [node("x"), node("y")],
                edges: [
                    { id: "1", source: "x", target: "y" },
                    { id: "2", source: "y", target: "x" },
                ],
            },
        ],
        [
            "too many nodes",
            {
                ...valid,
                nodes: Array.from({ length: WORKFLOW_MAX_NODES + 1 }, (_, i) =>
                    node(`n${i}`),
                ),
                edges: [],
            },
        ],
    ])("rejects %s", (_name, value) => {
        expect(accepts(value)).toBe(false);
    });
});

// PostgreSQL's length() counts code points, so the database and this schema
// agree only while Zod does too. These cases pin that behavior.
describe("node label limits", () => {
    const acceptsLabel = (label: string) =>
        accepts({
            schemaVersion: 1,
            nodes: [{ ...node("a"), data: { label } }],
            edges: [],
        });

    it.each<[string, string, boolean]>([
        ["80 ASCII characters", "a".repeat(80), true],
        ["81 ASCII characters", "a".repeat(81), false],
        ["80 astral characters (160 UTF-16 units)", "😀".repeat(80), true],
        ["81 astral characters", "😀".repeat(81), false],
        ["80 code points of combining pairs", "e\u0301".repeat(40), true],
        ["82 code points of combining pairs", "e\u0301".repeat(41), false],
        ["80 characters inside Unicode padding", `\u2003${"a".repeat(80)}\uFEFF`, true],
        ["81 characters with interior EM SPACEs", `a${"\u2003".repeat(79)}b`, false],
        ["an empty label", "", false],
        ["spaces", "   ", false],
        ["EM SPACE", "\u2003", false],
        ["NO-BREAK SPACE", "\u00A0", false],
        ["IDEOGRAPHIC SPACE", "\u3000", false],
        ["mixed whitespace", " \t\n\u2003\u2028\uFEFF", false],
        ["ZERO WIDTH SPACE, which trim() keeps", "\u200B", true],
    ])("%s", (_name, label, expected) => {
        expect(acceptsLabel(label)).toBe(expected);
    });
});

describe("characters PostgreSQL cannot store", () => {
    const messages = (value: unknown, schema = createWorkflowSchema) =>
        schema.safeParse(value).error?.issues.map(({ message }) => message);

    it.each<[string, string]>([
        ["NUL", "a\u0000b"],
        ["an unpaired high surrogate", "a\ud800"],
        ["an unpaired low surrogate", "\udc00a"],
    ])("rejects %s with a useful message", (_name, text) => {
        for (const input of [
            { name: text, description: "" },
            { name: "A", description: text },
        ]) {
            expect(messages(input)).toContain(UNSUPPORTED_TEXT_MESSAGE);
        }
        for (const change of [
            { nodes: [{ ...node("a"), data: { label: text } }], edges: [] },
            { nodes: [node(text)], edges: [] },
            { edges: [{ id: text, source: "a", target: "b" }] },
        ]) {
            const result = workflowDefinitionSchema.safeParse({
                ...valid,
                ...change,
            });
            expect(result.error?.issues.map(({ message }) => message)).toContain(
                UNSUPPORTED_TEXT_MESSAGE,
            );
        }
    });

    it("accepts paired surrogates and other control characters", () => {
        expect(messages({ name: "😀\u0001", description: "a\nb" })).toBe(
            undefined,
        );
    });
});

describe("action input schemas", () => {
    const definition = valid as WorkflowDefinition;

    it("trims and requires a name", () => {
        expect(
            createWorkflowSchema.parse({ name: "  Triage ", description: "" }),
        ).toEqual({ name: "Triage", description: "" });
        expect(
            createWorkflowSchema.safeParse({ name: "  ", description: "" })
                .success,
        ).toBe(false);
    });

    it("rejects client-supplied owners", () => {
        expect(
            createWorkflowSchema.safeParse({
                name: "A",
                description: "",
                user_id: ID,
            }).success,
        ).toBe(false);
        expect(
            saveWorkflowSchema.safeParse({
                id: ID,
                revision: 1,
                definition,
                userId: ID,
            }).success,
        ).toBe(false);
    });

    it("requires a valid ID and revision to save", () => {
        const save = (change: object) =>
            saveWorkflowSchema.safeParse({
                id: ID,
                revision: 1,
                definition,
                ...change,
            }).success;
        expect(save({})).toBe(true);
        expect(save({ id: "nope" })).toBe(false);
        expect(save({ revision: 0 })).toBe(false);
        expect(save({ revision: 1.5 })).toBe(false);
    });
});

describe("getNextNodeLabel", () => {
    it("numbers repeated labels and fills gaps", () => {
        expect(getNextNodeLabel("tool", [])).toBe("Tool");
        expect(getNextNodeLabel("tool", ["Tool", "Tool 3"])).toBe("Tool 2");
    });
});
