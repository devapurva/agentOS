import { EdgeChangeset, NodeChangeset, type NodeChange } from "@xyflow/react";
import { describe, expect, it } from "vitest";
import {
    createBuilderStore,
    type SaveSnapshot,
} from "@/features/workflows/builder/builder-store";
import {
    toWorkflowDefinition,
    type FlowEdge,
    type FlowNode,
} from "@/features/workflows/builder/flow-adapter";
import {
    WORKFLOW_MAX_NODES,
    createEmptyDefinition,
    type WorkflowDefinition,
} from "@/features/workflows/workflows-data";

const definition: WorkflowDefinition = {
    schemaVersion: 1,
    nodes: ["a", "b", "c"].map((id, index) => ({
        id,
        type: "agent",
        position: { x: index * 100, y: 0 },
        data: { label: id },
    })),
    edges: [
        { id: "ab", source: "a", target: "b" },
        { id: "bc", source: "b", target: "c" },
    ],
};

const createStore = () => createBuilderStore({ definition, revision: 3 });
type Store = ReturnType<typeof createStore>;

const changeNodes = (store: Store, ...changes: NodeChange<FlowNode>[]) =>
    store.getState().applyNodeChanges(new NodeChangeset<FlowNode>(changes));

const getDefinition = (store: Store) =>
    toWorkflowDefinition(store.getState().nodes, store.getState().edges);

function startSave(store: Store): SaveSnapshot {
    const snapshot = store.getState().beginSave();
    if (!snapshot) throw new Error("Expected a save to start.");
    return snapshot;
}

const move = (store: Store, x: number) =>
    changeNodes(store, { id: "a", type: "position", position: { x, y: 5 } });

describe("editing", () => {
    it("starts clean with the loaded graph", () => {
        const store = createStore();
        expect(getDefinition(store)).toEqual(definition);
        expect(store.getState()).toMatchObject({
            revision: 3,
            isDirty: false,
            saveStatus: "idle",
        });
    });

    it("moves nodes and marks the workflow unsaved", () => {
        const store = createStore();
        move(store, 42);
        expect(getDefinition(store).nodes[0].position).toEqual({ x: 42, y: 5 });
        expect(store.getState().isDirty).toBe(true);
    });

    it("does not count selecting, measuring or clicking as edits", () => {
        const store = createStore();
        changeNodes(
            store,
            { id: "a", type: "select", selected: true },
            {
                id: "a",
                type: "dimensions",
                dimensions: { width: 208, height: 56 },
            },
            {
                id: "a",
                type: "position",
                position: { x: 0, y: 0 },
                dragging: false,
            },
        );
        expect(store.getState().nodes[0].selected).toBe(true);
        expect(store.getState().isDirty).toBe(false);
    });

    it("adds nodes with unique IDs and labels, up to the limit", () => {
        const store = createStore();
        const { addNode } = store.getState();
        expect(addNode("tool", { x: 1, y: 2 })).toBe(true);
        expect(addNode("tool", { x: 3, y: 4 })).toBe(true);

        const added = getDefinition(store).nodes.slice(3);
        expect(added.map((node) => node.data.label)).toEqual([
            "Tool",
            "Tool 2",
        ]);
        expect(added[0].id).not.toBe(added[1].id);

        while (store.getState().nodes.length < WORKFLOW_MAX_NODES) {
            addNode("tool", { x: 0, y: 0 });
        }
        expect(addNode("tool", { x: 0, y: 0 })).toBe(false);
        expect(store.getState().nodes).toHaveLength(WORKFLOW_MAX_NODES);
    });

    it("connects nodes, keeping the condition branch", () => {
        const store = createStore();
        store.getState().addNode("condition", { x: 0, y: 0 });
        const condition = getDefinition(store).nodes[3].id;
        expect(
            store.getState().connect({
                source: condition,
                target: "a",
                sourceHandle: "true",
            }),
        ).toBeNull();
        expect(getDefinition(store).edges[2]).toMatchObject({
            source: condition,
            target: "a",
            sourceHandle: "true",
        });
    });

    it("refuses cycles and leaves the graph untouched", () => {
        const store = createStore();
        expect(store.getState().connect({ source: "c", target: "a" })).toBe(
            "cycle",
        );
        expect(getDefinition(store)).toEqual(definition);
        expect(store.getState().isDirty).toBe(false);
    });

    it("deletes selected nodes together with their edges", () => {
        const store = createStore();
        store.getState().deleteSelection();
        expect(store.getState().isDirty).toBe(false);

        changeNodes(store, { id: "a", type: "select", selected: true });
        store.getState().deleteSelection();
        expect(getDefinition(store).nodes.map(({ id }) => id)).toEqual([
            "b",
            "c",
        ]);
        expect(getDefinition(store).edges.map(({ id }) => id)).toEqual(["bc"]);
        expect(store.getState().isDirty).toBe(true);
    });

    it("deletes an edge on its own", () => {
        const store = createStore();
        store
            .getState()
            .applyEdgeChanges(
                new EdgeChangeset<FlowEdge>([{ id: "ab", type: "remove" }]),
            );
        expect(getDefinition(store).nodes).toHaveLength(3);
        expect(getDefinition(store).edges.map(({ id }) => id)).toEqual(["bc"]);
        expect(store.getState().isDirty).toBe(true);
    });
});

describe("saving", () => {
    it("does nothing without changes", () => {
        expect(createStore().getState().beginSave()).toBeNull();
    });

    it("sends the loaded revision and adopts the new one", () => {
        const store = createStore();
        move(store, 1);
        const snapshot = startSave(store);
        expect(snapshot.revision).toBe(3);
        expect(snapshot.definition).toEqual(getDefinition(store));
        expect(store.getState().saveStatus).toBe("saving");
        expect(store.getState().beginSave()).toBeNull();

        store.getState().finishSave(snapshot, { status: "saved", revision: 4 });
        expect(store.getState()).toMatchObject({
            revision: 4,
            isDirty: false,
            saveStatus: "saved",
        });
    });

    it("stays unsaved when edited while a save was running", () => {
        const store = createStore();
        move(store, 1);
        const snapshot = startSave(store);
        move(store, 2);
        store.getState().finishSave(snapshot, { status: "saved", revision: 4 });
        expect(store.getState()).toMatchObject({
            revision: 4,
            isDirty: true,
            saveStatus: "idle",
        });
        expect(startSave(store).revision).toBe(4);
    });

    it("keeps edits after an error and allows a retry", () => {
        const store = createStore();
        move(store, 7);
        store
            .getState()
            .finishSave(startSave(store), { status: "error", message: "Boom." });
        expect(store.getState()).toMatchObject({
            revision: 3,
            isDirty: true,
            saveStatus: "error",
            saveError: "Boom.",
        });
        expect(getDefinition(store).nodes[0].position.x).toBe(7);
        expect(startSave(store).revision).toBe(3);
    });

    it("keeps edits after a conflict and blocks further saves", () => {
        const store = createStore();
        move(store, 7);
        store
            .getState()
            .finishSave(startSave(store), { status: "conflict" });
        move(store, 8);
        expect(store.getState()).toMatchObject({
            isDirty: true,
            saveStatus: "conflict",
        });
        expect(getDefinition(store).nodes[0].position.x).toBe(8);
        expect(store.getState().beginSave()).toBeNull();
    });
});

describe("syncFromServer", () => {
    const newer = { definition: createEmptyDefinition(), revision: 9 };

    it("adopts a newer version when there are no local edits", () => {
        const store = createStore();
        store.getState().syncFromServer(newer);
        expect(store.getState()).toMatchObject({ nodes: [], revision: 9 });
    });

    it("never discards local edits or goes back in time", () => {
        const edited = createStore();
        move(edited, 1);
        edited.getState().syncFromServer(newer);
        expect(edited.getState().revision).toBe(3);
        expect(edited.getState().nodes).toHaveLength(3);

        const current = createStore();
        current.getState().syncFromServer({ ...newer, revision: 3 });
        expect(current.getState().nodes).toHaveLength(3);
    });
});

it("keeps separate stores isolated", () => {
    const first = createStore();
    const second = createStore();
    first.getState().addNode("tool", { x: 0, y: 0 });
    move(first, 99);
    expect(getDefinition(second)).toEqual(definition);
    expect(second.getState().isDirty).toBe(false);
});

describe("node configuration", () => {
    const agentId = "c1111111-1111-4111-8111-111111111111";
    const configOf = (store: Store) =>
        getDefinition(store).nodes[0].data.config;

    it("sets a config and marks the workflow unsaved", () => {
        const store = createStore();
        store.getState().setNodeConfig("a", { agentId });

        expect(configOf(store)).toEqual({ agentId });
        expect(store.getState()).toMatchObject({
            isDirty: true,
            editCount: 1,
        });
    });

    it("ignores an identical config and unknown nodes", () => {
        const store = createStore();
        store.getState().setNodeConfig("a", { agentId });
        const { nodes } = store.getState();

        store.getState().setNodeConfig("a", { agentId });
        store.getState().setNodeConfig("gone", { agentId });
        store.getState().setNodeConfig("b", {});
        store.getState().setNodeConfig("b", { agentId: undefined });

        expect(store.getState().editCount).toBe(1);
        expect(store.getState().nodes).toBe(nodes);
    });

    it("removes the config when nothing is set", () => {
        const store = createStore();
        store.getState().setNodeConfig("a", { agentId });
        store.getState().setNodeConfig("a", { agentId: undefined });

        expect(store.getState().nodes[0].data).not.toHaveProperty("config");
        expect(getDefinition(store)).toEqual(definition);
        expect(store.getState().editCount).toBe(2);
    });

    it("saves the config and reloads it unchanged", () => {
        const store = createStore();
        store.getState().setNodeConfig("a", { agentId });
        const snapshot = startSave(store);
        store
            .getState()
            .finishSave(snapshot, { status: "saved", revision: 4 });

        const reloaded = createBuilderStore({
            definition: JSON.parse(JSON.stringify(snapshot.definition)),
            revision: 4,
        });
        expect(configOf(reloaded)).toEqual({ agentId });
        expect(store.getState().isDirty).toBe(false);
    });

    it("keeps a config changed while a save is in progress", () => {
        const store = createStore();
        store.getState().setNodeConfig("a", { agentId });
        const snapshot = startSave(store);
        store.getState().setNodeConfig("a", {});
        store
            .getState()
            .finishSave(snapshot, { status: "saved", revision: 4 });

        expect(snapshot.definition.nodes[0].data.config).toEqual({ agentId });
        expect(configOf(store)).toBeUndefined();
        expect(store.getState()).toMatchObject({
            isDirty: true,
            revision: 4,
            saveStatus: "idle",
        });
    });
});
