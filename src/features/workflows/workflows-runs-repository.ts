/**
 * Reads and writes workflow runs through the Stage 1 database functions.
 *
 * Authentication is resolved by the caller. The functions that write run as
 * the signed-in user inside the database, which checks ownership with
 * auth.uid(), so none of them takes a user. Reads take the user ID the caller
 * has resolved and filter by it in addition to RLS.
 */
import "server-only";

import { z } from "zod";
import { isUuid } from "@/features/executions/executions-data";
import {
    workflowEventSchema,
    type WorkflowEvent,
} from "@/features/workflows/engine/events";
import {
    WORKFLOW_RUN_MAX_EVENTS,
    isWorkflowRunStatus,
    type StartedWorkflowRun,
    type WorkflowRun,
    type WorkflowRunCancelState,
    type WorkflowRunErrorKind,
    type ActiveWorkflowRun,
    type WorkflowRunSnapshot,
    type WorkflowRunStatus,
} from "@/features/workflows/workflows-runs-data";
import type { WorkflowsSupabaseClient } from "@/features/workflows/workflows-repository";

export class WorkflowRunRepositoryError extends Error {
    constructor(
        readonly kind: WorkflowRunErrorKind,
        message: string,
    ) {
        super(message);
        this.name = "WorkflowRunRepositoryError";
    }
}

type Operation =
    | "start"
    | "append"
    | "cancel"
    | "interrupt"
    | "load"
    | "events";

/** SQLSTATEs raised by the functions. 55000 means different things. */
const sqlstateKinds: Record<
    Exclude<Operation, "load" | "events">,
    Record<string, WorkflowRunErrorKind>
> = {
    start: {
        "28000": "unauthenticated",
        P0002: "not_found",
        "55000": "stale_revision",
        "23505": "already_running",
        // configuration_limit_exceeded: the per-user cap on running runs.
        "53400": "too_many_runs",
        // The per-user rate limit on creating runs.
        "54429": "rate_limited",
    },
    append: {
        "28000": "unauthenticated",
        P0002: "not_found",
        "55000": "run_ended",
        "23514": "invalid_event",
        "22023": "out_of_sequence",
        "54000": "limit_exceeded",
    },
    cancel: { "28000": "unauthenticated", P0002: "not_found" },
    interrupt: { "28000": "unauthenticated", P0002: "not_found" },
};

const messages: Record<WorkflowRunErrorKind, string> = {
    unauthenticated: "Your session could not be verified.",
    not_found: "The workflow run was not found.",
    stale_revision: "The workflow has changed.",
    already_running: "The workflow is already running.",
    too_many_runs: "Too many workflow runs are running.",
    rate_limited: "Too many workflow runs were started recently.",
    run_ended: "The workflow run has already ended.",
    out_of_sequence: "The run event is out of sequence.",
    invalid_event: "The run event was refused.",
    limit_exceeded: "The workflow run has too much event data.",
    query_failed: "The workflow run operation could not be completed.",
};

const fail = (kind: WorkflowRunErrorKind) =>
    new WorkflowRunRepositoryError(kind, messages[kind]);

/** A SQLSTATE, or "unknown" for anything else, so nothing else is logged. */
function getSqlstate(error: unknown) {
    const code =
        typeof error === "object" && error !== null && "code" in error
            ? error.code
            : undefined;
    return typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)
        ? code
        : "unknown";
}

function queryFailed(operation: Operation, error: unknown) {
    // Never the message, which may carry names, input or event text.
    console.error(
        `Workflow run ${operation} failed (code: ${getSqlstate(error)}).`,
    );
    return fail("query_failed");
}

function malformed(operation: Operation) {
    console.error(`Workflow run ${operation} failed (code: malformed).`);
    return fail("query_failed");
}

/** An error from the database, as the typed error for this operation. */
function mapDatabaseError(operation: Operation, error: unknown) {
    if (operation !== "load" && operation !== "events") {
        const kind = sqlstateKinds[operation][getSqlstate(error)];
        if (kind) return fail(kind);
    }
    return queryFailed(operation, error);
}

/** Runs one database call, turning every failure into a typed error. */
async function call<T>(
    operation: Operation,
    request: () => PromiseLike<{ data: T; error: unknown }>,
): Promise<T> {
    let result;
    try {
        result = await request();
    } catch (error) {
        throw queryFailed(operation, error);
    }
    if (result.error) throw mapDatabaseError(operation, result.error);
    return result.data;
}

const uuid = z.string().refine(isUuid);
const status = z.string().refine(isWorkflowRunStatus);
const timestamp = z.string().transform((value, context) => {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
        context.addIssue({ code: "custom", message: "Invalid timestamp." });
        return z.NEVER;
    }
    return date.toISOString();
});
const count = z.int().min(0);

const startedRowSchema = z.strictObject({
    run_id: uuid,
    status,
    created: z.boolean(),
});

const outputsSchema = z.array(
    z.strictObject({ nodeId: z.string(), output: z.string() }),
);

const runRowSchema = z.strictObject({
    id: uuid,
    workflow_id: uuid.nullable(),
    workflow_name: z.string(),
    workflow_revision: z.int().min(1),
    status,
    outputs: outputsSchema.nullable(),
    error_code: z.string().nullable(),
    error_message: z.string().nullable(),
    cancel_requested_at: timestamp.nullable(),
    heartbeat_at: timestamp,
    last_seq: count,
    created_at: timestamp,
    started_at: timestamp,
    completed_at: timestamp.nullable(),
});

const snapshotRowSchema = z.strictObject({
    id: uuid,
    workflow_id: uuid.nullable(),
    workflow_revision: z.int().min(1),
    definition: z.unknown().refine((value) => value !== undefined),
    input: z.string(),
    status,
    last_seq: count,
});

const cancelRowSchema = z.strictObject({
    status,
    cancel_requested_at: timestamp.nullable(),
});

const eventRowSchema = z.strictObject({
    run_id: uuid,
    seq: z.int().min(1),
    type: z.string(),
    node_id: z.string().nullable(),
    payload: z.unknown(),
    created_at: timestamp,
});

const activeRowSchema = z.strictObject({
    id: uuid,
    status,
    workflow_revision: z.int().min(1),
    started_at: timestamp,
});

const RUN_COLUMNS =
    "id,workflow_id,workflow_name,workflow_revision,status,outputs,error_code,error_message,cancel_requested_at,heartbeat_at,last_seq,created_at,started_at,completed_at";
const SNAPSHOT_COLUMNS =
    "id,workflow_id,workflow_revision,definition,input,status,last_seq";
const ACTIVE_COLUMNS = "id,status,workflow_revision,started_at";
const CANCEL_COLUMNS = "status,cancel_requested_at";
const EVENT_COLUMNS = "run_id,seq,type,node_id,payload,created_at";

function parseRow<T>(
    operation: Operation,
    schema: z.ZodType<T>,
    row: unknown,
): T {
    const parsed = schema.safeParse(row);
    if (!parsed.success) throw malformed(operation);
    return parsed.data;
}

/** The status a function returned, which must be one the table allows. */
function parseStatus(operation: Operation, data: unknown): WorkflowRunStatus {
    if (!isWorkflowRunStatus(data)) throw malformed(operation);
    return data;
}

/**
 * Reads at most one row owned by the user. A malformed ID is the same as a
 * missing row, so callers cannot tell the two apart.
 */
async function readOne<T>(
    operation: Operation,
    table: "workflow_runs",
    columns: string,
    userId: string,
    runId: string,
    schema: z.ZodType<T>,
    supabase: WorkflowsSupabaseClient,
): Promise<T | null> {
    if (!isUuid(runId)) return null;
    const row = await call<unknown>(operation, () =>
        supabase
            .from(table)
            .select(columns)
            .eq("id", runId)
            .eq("user_id", userId)
            .maybeSingle()
            .overrideTypes<unknown, { merge: false }>(),
    );
    return row === null ? null : parseRow(operation, schema, row);
}

/**
 * Starts a run from the saved workflow at the given revision. A repeated key
 * returns the original run with created = false, whatever the other
 * arguments are. Only a caller that gets created = true may execute the run.
 */
export async function startWorkflowRun(
    supabase: WorkflowsSupabaseClient,
    params: {
        workflowId: string;
        expectedRevision: number;
        input: string;
        idempotencyKey: string;
    },
): Promise<StartedWorkflowRun> {
    const { workflowId, expectedRevision, input, idempotencyKey } = params;
    // A caller's mistake, which the database could only report as an error.
    if (
        !isUuid(idempotencyKey) ||
        !Number.isSafeInteger(expectedRevision) ||
        expectedRevision < 1 ||
        typeof input !== "string"
    ) {
        throw new TypeError("The run could not be started: invalid arguments.");
    }
    if (!isUuid(workflowId)) throw fail("not_found");

    const rows = await call<unknown>("start", () =>
        supabase.rpc("start_workflow_run", {
            p_workflow_id: workflowId,
            p_expected_revision: expectedRevision,
            p_input: input,
            p_idempotency_key: idempotencyKey,
        }),
    );
    // A function that returns a table comes back as an array of rows.
    if (!Array.isArray(rows) || rows.length !== 1) throw malformed("start");
    const row = parseRow("start", startedRowSchema, rows[0]);
    return {
        runId: row.run_id,
        status: row.status as WorkflowRunStatus,
        created: row.created,
    };
}

/**
 * Stores the engine's next event and returns the run's status afterwards. A
 * terminal event ends the run in the same transaction.
 */
export async function appendWorkflowRunEvent(
    supabase: WorkflowsSupabaseClient,
    runId: string,
    event: WorkflowEvent,
): Promise<WorkflowRunStatus> {
    if (!isUuid(runId)) throw fail("not_found");
    const data = await call<unknown>("append", () =>
        supabase.rpc("append_workflow_run_event", {
            p_run_id: runId,
            p_event: event,
        }),
    );
    return parseStatus("append", data);
}

/** Records that the user wants the run to stop. Returns its status. */
export async function requestWorkflowRunCancel(
    supabase: WorkflowsSupabaseClient,
    runId: string,
): Promise<WorkflowRunStatus> {
    if (!isUuid(runId)) throw fail("not_found");
    const data = await call<unknown>("cancel", () =>
        supabase.rpc("request_workflow_run_cancel", { p_run_id: runId }),
    );
    return parseStatus("cancel", data);
}

/**
 * Fails a run whose process died. The database leaves a run alone that has
 * recorded progress in the last 15 minutes. Returns the run's status.
 */
export async function markWorkflowRunInterrupted(
    supabase: WorkflowsSupabaseClient,
    runId: string,
): Promise<WorkflowRunStatus> {
    if (!isUuid(runId)) throw fail("not_found");
    const data = await call<unknown>("interrupt", () =>
        supabase.rpc("mark_workflow_run_interrupted", { p_run_id: runId }),
    );
    return parseStatus("interrupt", data);
}

/** The run, without its definition and input. Null if it is not the user's. */
export async function getWorkflowRun(
    supabase: WorkflowsSupabaseClient,
    userId: string,
    runId: string,
): Promise<WorkflowRun | null> {
    const row = await readOne(
        "load",
        "workflow_runs",
        RUN_COLUMNS,
        userId,
        runId,
        runRowSchema,
        supabase,
    );
    return row && {
        id: row.id,
        workflowId: row.workflow_id,
        workflowName: row.workflow_name,
        workflowRevision: row.workflow_revision,
        status: row.status as WorkflowRunStatus,
        outputs: row.outputs,
        errorCode: row.error_code,
        errorMessage: row.error_message,
        cancelRequestedAt: row.cancel_requested_at,
        heartbeatAt: row.heartbeat_at,
        lastSeq: row.last_seq,
        createdAt: row.created_at,
        startedAt: row.started_at,
        completedAt: row.completed_at,
    };
}

/**
 * The run of this workflow that is running, or null. A workflow has at most
 * one, which the database guarantees. Only what is needed to reconnect to it
 * is read: neither the definition nor the input. It throws not_found for a
 * workflow that is not the user's, so that nothing is learned about others.
 * Read only.
 */
export async function getActiveWorkflowRun(
    supabase: WorkflowsSupabaseClient,
    userId: string,
    workflowId: string,
): Promise<ActiveWorkflowRun | null> {
    if (!isUuid(workflowId)) throw fail("not_found");
    const workflow = await call<unknown>("load", () =>
        supabase
            .from("workflows")
            .select("id")
            .eq("id", workflowId)
            .eq("user_id", userId)
            .maybeSingle()
            .overrideTypes<unknown, { merge: false }>(),
    );
    if (workflow === null) throw fail("not_found");

    const row = await call<unknown>("load", () =>
        supabase
            .from("workflow_runs")
            .select(ACTIVE_COLUMNS)
            .eq("workflow_id", workflowId)
            .eq("user_id", userId)
            .eq("status", "running")
            .maybeSingle()
            .overrideTypes<unknown, { merge: false }>(),
    );
    if (row === null) return null;
    const parsed = parseRow("load", activeRowSchema, row);
    return {
        id: parsed.id,
        status: parsed.status as WorkflowRunStatus,
        workflowRevision: parsed.workflow_revision,
        startedAt: parsed.started_at,
    };
}

/** What an execution runs: the definition and input stored with the run. */
export async function getWorkflowRunSnapshot(
    supabase: WorkflowsSupabaseClient,
    userId: string,
    runId: string,
): Promise<WorkflowRunSnapshot | null> {
    const row = await readOne(
        "load",
        "workflow_runs",
        SNAPSHOT_COLUMNS,
        userId,
        runId,
        snapshotRowSchema,
        supabase,
    );
    return row && {
        id: row.id,
        workflowId: row.workflow_id,
        workflowRevision: row.workflow_revision,
        definition: row.definition,
        input: row.input,
        status: row.status as WorkflowRunStatus,
        lastSeq: row.last_seq,
    };
}

/** Two columns, for polling whether the user has asked the run to stop. */
export async function getWorkflowRunCancelState(
    supabase: WorkflowsSupabaseClient,
    userId: string,
    runId: string,
): Promise<WorkflowRunCancelState | null> {
    const row = await readOne(
        "load",
        "workflow_runs",
        CANCEL_COLUMNS,
        userId,
        runId,
        cancelRowSchema,
        supabase,
    );
    return row && {
        status: row.status as WorkflowRunStatus,
        cancelRequestedAt: row.cancel_requested_at,
    };
}

/**
 * The run's events after afterSeq, in order, restored as the engine emitted
 * them. Empty for a run that is missing or not the user's.
 */
export async function listWorkflowRunEvents(
    supabase: WorkflowsSupabaseClient,
    userId: string,
    runId: string,
    { afterSeq = 0 }: { afterSeq?: number } = {},
): Promise<WorkflowEvent[]> {
    if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) {
        throw new RangeError("afterSeq must be a non-negative integer.");
    }
    if (!isUuid(runId)) return [];

    const rows = await call<unknown>("events", () =>
        supabase
            .from("workflow_run_events")
            .select(EVENT_COLUMNS)
            .eq("run_id", runId)
            .eq("user_id", userId)
            .gt("seq", afterSeq)
            .order("seq", { ascending: true })
            .limit(WORKFLOW_RUN_MAX_EVENTS)
            .overrideTypes<unknown, { merge: false }>(),
    );
    if (!Array.isArray(rows)) throw malformed("events");

    let previous = afterSeq;
    return rows.map((raw) => {
        const row = parseRow("events", eventRowSchema, raw);
        // Ordered by the query; a database that says otherwise is not trusted.
        if (row.run_id !== runId || row.seq <= previous) {
            throw malformed("events");
        }
        previous = row.seq;

        const parsed = workflowEventSchema.safeParse({
            runId: row.run_id,
            seq: row.seq,
            timestamp: row.created_at,
            type: row.type,
            ...(row.node_id === null ? {} : { nodeId: row.node_id }),
            payload: row.payload,
        });
        if (!parsed.success) throw malformed("events");
        return parsed.data;
    });
}
