import { z } from "zod";
import { isUuid } from "@/features/executions/executions-data";
import {
    WORKFLOW_DESCRIPTION_MAX_LENGTH,
    WORKFLOW_ID_MAX_LENGTH,
    WORKFLOW_MAX_COORDINATE,
    WORKFLOW_MAX_EDGES,
    WORKFLOW_MAX_NODES,
    WORKFLOW_NAME_MAX_LENGTH,
    WORKFLOW_NODE_LABEL_MAX_LENGTH,
    WORKFLOW_SCHEMA_VERSION,
    conditionHandles,
    workflowNodeTypes,
    type WorkflowDefinition,
} from "@/features/workflows/workflows-data";
import {
    connectionProblemMessages,
    findGraphIssues,
    type GraphIssue,
} from "@/features/workflows/workflows-graph";

export const UNSUPPORTED_TEXT_MESSAGE =
    "Text contains characters that can't be saved. Remove them and try again.";

// PostgreSQL text and jsonb cannot store NUL or an unpaired surrogate. With
// the u flag, \p{Surrogate} matches only unpaired ones, so emoji still pass.
const UNSTORABLE_CHARACTER = /[\0\p{Surrogate}]/u;

export function isStorableText(value: string) {
    return !UNSTORABLE_CHARACTER.test(value);
}

const storableString = z
    .string()
    .refine(isStorableText, UNSUPPORTED_TEXT_MESSAGE);

const elementId = storableString.min(1).max(WORKFLOW_ID_MAX_LENGTH);

// z.number() already rejects NaN and infinite values.
const coordinate = z
    .number()
    .min(-WORKFLOW_MAX_COORDINATE)
    .max(WORKFLOW_MAX_COORDINATE);

const nodeSchema = z.strictObject({
    id: elementId,
    type: z.enum(workflowNodeTypes),
    position: z.strictObject({ x: coordinate, y: coordinate }),
    data: z.strictObject({
        label: storableString.trim().min(1).max(WORKFLOW_NODE_LABEL_MAX_LENGTH),
    }),
});

const edgeSchema = z.strictObject({
    id: elementId,
    source: elementId,
    target: elementId,
    sourceHandle: z.enum(conditionHandles).optional(),
});

function describeGraphIssue(issue: GraphIssue) {
    switch (issue.kind) {
        case "duplicate_node_id":
            return `Duplicate node ID: ${issue.id}`;
        case "duplicate_edge_id":
            return `Duplicate edge ID: ${issue.id}`;
        case "invalid_edge":
            return `Edge ${issue.id}: ${connectionProblemMessages[issue.problem]}`;
        case "cycle":
            return "The workflow contains a loop.";
    }
}

/**
 * Validates an untrusted definition. Unknown keys are rejected rather than
 * dropped, so data is never lost silently. Incomplete drafts are valid: an
 * empty canvas, disconnected nodes and missing inputs or outputs all pass.
 */
export const workflowDefinitionSchema: z.ZodType<WorkflowDefinition> = z
    .strictObject({
        schemaVersion: z.literal(WORKFLOW_SCHEMA_VERSION),
        nodes: z.array(nodeSchema).max(WORKFLOW_MAX_NODES),
        edges: z.array(edgeSchema).max(WORKFLOW_MAX_EDGES),
    })
    .superRefine((definition, context) => {
        for (const issue of findGraphIssues(definition)) {
            context.addIssue({
                code: "custom",
                message: describeGraphIssue(issue),
            });
        }
    });

export const workflowIdSchema = z.string().refine(isUuid);

export const createWorkflowSchema = z.strictObject({
    name: storableString.trim().min(1).max(WORKFLOW_NAME_MAX_LENGTH),
    description: storableString.trim().max(WORKFLOW_DESCRIPTION_MAX_LENGTH),
});

export const saveWorkflowSchema = z.strictObject({
    id: workflowIdSchema,
    /** The revision the client loaded; the save fails if it is outdated. */
    revision: z.int().min(1),
    definition: workflowDefinitionSchema,
});

export type CreateWorkflowInput = z.infer<typeof createWorkflowSchema>;
export type SaveWorkflowInput = z.infer<typeof saveWorkflowSchema>;
