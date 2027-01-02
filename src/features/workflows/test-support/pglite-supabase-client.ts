/**
 * A stand-in for the Supabase client, backed by PGlite. Each call runs in its
 * own transaction as a given role, the way a Data API request does, and
 * answers the way PostgREST does: data, or an error carrying the SQLSTATE.
 * Only the query-builder methods the workflow code uses are imitated.
 */
import type { PGlite } from "@electric-sql/pglite";
import type { WorkflowsSupabaseClient } from "@/features/workflows/workflows-repository";

type Transaction = Parameters<Parameters<PGlite["transaction"]>[0]>[0];

/** Functions that return a table, which the Data API answers with a list. */
const tableFunctions = new Set([
    "start_workflow_run",
    "claim_workflow_run_execution",
]);

export function createClientFactory(db: PGlite) {
    /** What PostgREST answers with: data or an error carrying the SQLSTATE. */
    async function respond(
        user: string | null,
        role: "authenticated" | "anon",
        run: (tx: Transaction) => Promise<unknown>,
    ) {
        try {
            const data = await db.transaction(async (tx) => {
                // Local to this transaction, so that overlapping calls by
                // different users cannot see each other's identity.
                await tx.query(
                    "select set_config('request.jwt.claim.sub', $1, true)",
                    [user ?? ""],
                );
                await tx.exec(`set local role ${role}`);
                return run(tx);
            });
            return { data, error: null };
        } catch (error) {
            const { code, message } = error as { code?: string; message: string };
            return { data: null, error: { code, message } };
        }
    }

    /**
     * A Supabase client for one caller. A null user is a caller whose token is
     * valid for the database role but names nobody, as auth.uid() sees it.
     */
    return function clientFor(
        user: string | null,
        role: "authenticated" | "anon" = "authenticated",
    ) {
        const from = (table: string) => {
            let columns = "*";
            const where: string[] = [];
            const params: unknown[] = [];
            let order = "";
            let limit = "";
            let single = false;
            const bind = (value: unknown) => `$${params.push(value)}`;

            const run = () =>
                respond(user, role, async (tx) => {
                    const sql = `select to_jsonb(t) as row from (
                        select ${columns} from public.${table}
                        ${where.length ? `where ${where.join(" and ")}` : ""}
                        ${order} ${limit}) t`;
                    const { rows } = await tx.query<{ row: unknown }>(sql, params);
                    return single ? (rows[0]?.row ?? null) : rows.map((r) => r.row);
                });

            const query = {
                select: (list: string) => ((columns = list), query),
                eq: (column: string, value: unknown) => (
                    where.push(`${column} = ${bind(value)}`), query
                ),
                gt: (column: string, value: unknown) => (
                    where.push(`${column} > ${bind(value)}`), query
                ),
                in: (column: string, values: unknown[]) => (
                    where.push(`${column}::text = any(${bind(values)}::text[])`),
                    query
                ),
                order: (column: string, { ascending }: { ascending: boolean }) => (
                    (order = `order by ${column} ${ascending ? "asc" : "desc"}`),
                    query
                ),
                limit: (count: number) => ((limit = `limit ${count}`), query),
                // The signal only matters to a real network request.
            abortSignal: () => query,
            maybeSingle: () => ((single = true), query),
                overrideTypes: run,
            };
            return query;
        };

        const rpc = (name: string, args: Record<string, unknown>) =>
            respond(user, role, async (tx) => {
                const entries = Object.entries(args);
                const call = entries
                    .map(([key, value], index) => {
                        const json = typeof value === "object" && value !== null;
                        return `${key} => $${index + 1}${json ? "::text::jsonb" : ""}`;
                    })
                    .join(", ");
                const params = entries.map(([, value]) =>
                    typeof value === "object" && value !== null
                        ? JSON.stringify(value)
                        : value,
                );
                // A function that returns a table comes back as a list of rows.
                const sql =
                    tableFunctions.has(name)
                        ? `select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) as data
                           from public.${name}(${call}) t`
                        : `select to_jsonb(public.${name}(${call})) as data`;
                return (await tx.query<{ data: unknown }>(sql, params)).rows[0].data;
            });

        return {
            auth: {
                getUser: async () => ({
                    data: { user: user ? { id: user } : null },
                    error: null,
                }),
            },
            from,
            rpc,
        } as unknown as WorkflowsSupabaseClient;
    }
}
