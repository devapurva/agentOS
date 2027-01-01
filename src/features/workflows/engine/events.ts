/**
 * Events are the run's history. They are defined as schemas so that replay can
 * check history read back from storage, not only trust its static type.
 */
import { z } from "zod";
import { conditionHandles } from "@/features/workflows/workflows-data";

const usageSchema = z.strictObject({
    inputTokens: z.int().min(0).nullable(),
    outputTokens: z.int().min(0).nullable(),
    totalTokens: z.int().min(0).nullable(),
});

export const handlerResultSchema = z.object({
    output: z.string(),
    usage: usageSchema.nullable().optional(),
});

const errorSchema = z.strictObject({
    code: z.string(),
    message: z.string(),
});

const nodeOutputSchema = z.strictObject({
    nodeId: z.string(),
    output: z.string(),
});

const failureSchema = z.strictObject({
    nodeId: z.string(),
    error: errorSchema,
});

const skipReasonSchema = z.enum(["branch_not_taken", "run_failed"]);
const approvalDecisionSchema = z.enum(["approved", "rejected"]);
/** Why a run stopped without ending: a requested pause or an approval. */
const pauseReasonSchema = z.enum(["manual", "approval"]);
/**
 * Why a run went on: it was paused, or it was interrupted without warning and
 * is being recovered. The second is the only way an in-flight node can start
 * again.
 */
const resumeReasonSchema = z.enum(["paused", "interrupted"]);

const envelope = {
    runId: z.string().min(1),
    seq: z.int().min(1),
    timestamp: z.iso.datetime(),
};
const nodeEnvelope = { ...envelope, nodeId: z.string().min(1) };

export const workflowEventSchema = z.discriminatedUnion("type", [
    z.strictObject({
        ...envelope,
        type: z.literal("run.started"),
        payload: z.strictObject({
            input: z.string(),
            /** Every node, in the order the run will resolve them. */
            nodeIds: z.array(z.string().min(1)).min(1),
        }),
    }),
    z.strictObject({
        ...nodeEnvelope,
        type: z.literal("node.started"),
        payload: z.strictObject({ input: z.string() }),
    }),
    z.strictObject({
        ...nodeEnvelope,
        /** The node is started and now needs a person: its input is the content. */
        type: z.literal("node.waiting"),
        payload: z.strictObject({}),
    }),
    z.strictObject({
        ...nodeEnvelope,
        /** Recorded while the run is paused; the engine applies it on resume. */
        type: z.literal("approval.decided"),
        payload: z.strictObject({ decision: approvalDecisionSchema }),
    }),
    z.strictObject({
        ...nodeEnvelope,
        type: z.literal("node.completed"),
        payload: z.strictObject({
            output: z.string(),
            branch: z.enum(conditionHandles).optional(),
            usage: usageSchema.nullable().optional(),
        }),
    }),
    z.strictObject({
        ...nodeEnvelope,
        type: z.literal("node.failed"),
        payload: z.strictObject({ error: errorSchema }),
    }),
    z.strictObject({
        ...nodeEnvelope,
        type: z.literal("node.skipped"),
        payload: z.strictObject({ reason: skipReasonSchema }),
    }),
    z.strictObject({
        ...envelope,
        type: z.literal("run.paused"),
        payload: z.strictObject({ reason: pauseReasonSchema }),
    }),
    z.strictObject({
        ...envelope,
        type: z.literal("run.resumed"),
        payload: z.strictObject({ reason: resumeReasonSchema }),
    }),
    z.strictObject({
        ...envelope,
        type: z.literal("run.succeeded"),
        payload: z.strictObject({ outputs: z.array(nodeOutputSchema).min(1) }),
    }),
    z.strictObject({
        ...envelope,
        type: z.literal("run.failed"),
        payload: failureSchema,
    }),
]);

export type WorkflowEvent = z.infer<typeof workflowEventSchema>;
export type WorkflowEventType = WorkflowEvent["type"];
export type NodeOutput = z.infer<typeof nodeOutputSchema>;
export type NodeFailure = z.infer<typeof failureSchema>;
export type SkipReason = z.infer<typeof skipReasonSchema>;
export type ApprovalDecision = z.infer<typeof approvalDecisionSchema>;
export type PauseReason = z.infer<typeof pauseReasonSchema>;
export type ResumeReason = z.infer<typeof resumeReasonSchema>;
