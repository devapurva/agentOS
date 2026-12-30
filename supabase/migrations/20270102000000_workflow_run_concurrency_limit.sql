-- Day 21: per-user limits on workflow runs.
--
-- Real agent nodes spend money, so how many runs one user can have executing
-- at once, and how many they can create in a period, must be bounded by the
-- database, not by a count made in application code, which two concurrent
-- requests would both pass. Two limits, both counted under the lock below:
--   concurrency  at most 3 runs with status 'running' at a time
--   rate         at most 10 runs created in any 10 minutes
--
-- start_workflow_run is replaced with the same signature, so its grants,
-- owner and callers are unchanged. The one addition is the check marked
-- below. Everything else is as in 20270101000000_workflow_runs.sql.
--
-- Guarantee. Every start by one user takes the same transaction-scoped
-- advisory lock before it counts that user's running runs and inserts a new
-- one, and holds it until it commits or rolls back. Starts by one user are
-- therefore serialised: the second waits for the first, and its count (a new
-- snapshot, taken after the lock is acquired under READ COMMITTED) includes
-- the first's committed row. No interleaving can leave a user with more than
-- the limit running, or created in the window. Starts by different users do
-- not wait for each other.
--
-- A start that is a repeat of an earlier idempotency key returns the original
-- run without counting, so a retry of a run that was allowed never fails
-- because the user is at the limit now. The key is looked up twice: before the
-- lock, which spares a plain retry from waiting for it, and again right after
-- it. Without the second lookup, two concurrent requests with one key could
-- both miss the first. The first would insert and commit, and the second,
-- acquiring the lock afterwards, would count that very run, find the limit
-- reached and raise 53400 instead of returning it.
--
-- Isolation. The count, and the second lookup, must see what a concurrent
-- start committed while this one waited for the lock. That holds in READ
-- COMMITTED, the default and what PostgREST uses, where every statement takes
-- a new snapshot. Under REPEATABLE READ or SERIALIZABLE the snapshot of the
-- first statement would be reused and the limit could be exceeded, so this
-- function must not be called from such a transaction.
--
-- Raised when a limit is reached, for callers to tell apart by SQLSTATE:
--   53400  configuration_limit_exceeded: the user already has 3 running runs
--   54429  the user has already created 10 runs in the last 10 minutes
-- The concurrency limit is checked first, because it is the one the user can
-- act on at once. Neither check runs for a repeated idempotency key, which
-- returns its original run and so never uses another slot. A start that is
-- refused rolls back with everything else: it creates no row, so it is not
-- counted as a run by either limit.
--
-- The rate counts every run created in the window, whatever its status,
-- including runs that have since ended, and including those of workflows that
-- were deleted (their rows stay, with no workflow). created_at is the start of
-- the transaction that inserted the row. Under the lock that can precede that
-- of an earlier committed start by the time it waited, which moves the edge of
-- the window by that wait and no more.
--
-- A run counts toward the concurrency limit until it ends. One whose process died stays running, and so
-- keeps counting, until mark_workflow_run_interrupted fails it, which
-- is allowed after 15 minutes without an event.
--
-- The limits are hard-coded here because they are safety bounds, not
-- settings. Changing one means a new migration.
--
-- What the tests can and cannot show. PGlite has a single connection, so the
-- tests run starts one after another: they prove the counts, the window, the
-- idempotent returns and the rollbacks, and that the lock is taken before
-- either count (by the order of the statements). They cannot prove that two
-- simultaneous starts are serialised: that rests on the semantics of
-- pg_advisory_xact_lock and READ COMMITTED described above, and wants a test
-- with two real connections against PostgreSQL.

-- Finds a user's recent runs for the rate check without reading the rest.
create index workflow_runs_user_id_created_at_idx
    on public.workflow_runs (user_id, created_at desc);

create or replace function public.start_workflow_run(
    p_workflow_id uuid,
    p_expected_revision integer,
    p_input text,
    p_idempotency_key uuid
)
returns table (run_id uuid, status text, created boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
    caller uuid := auth.uid();
    workflow record;
    max_running_runs constant integer := 3;
    max_runs_per_window constant integer := 10;
    rate_window constant interval := interval '10 minutes';
begin
    if caller is null then
        raise exception 'Authentication is required.' using errcode = '28000';
    end if;

    -- First, so that a retry still finds its run after the workflow has been
    -- edited or deleted, or the user has reached the limit.
    return query
        select runs.id, runs.status, false
        from public.workflow_runs as runs
        where runs.user_id = caller
            and runs.idempotency_key = p_idempotency_key;
    if found then
        return;
    end if;

    -- The lock keeps the workflow from being deleted before the insert.
    select workflows.name, workflows.revision, workflows.definition
    into workflow
    from public.workflows
    where workflows.id = p_workflow_id
        and workflows.user_id = caller
    for key share;
    if not found then
        raise exception 'The workflow was not found.' using errcode = 'P0002';
    end if;
    if workflow.revision is distinct from p_expected_revision then
        raise exception 'The workflow has changed.' using errcode = '55000';
    end if;

    -- The per-user limit. The lock is released when the transaction ends. A
    -- hash collision between two users only makes them wait for each other.
    perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('workflow_runs:' || caller::text, 0)
    );

    -- Again, now that no other start of this user is in progress: a request
    -- with this key that held the lock before us has committed its run.
    return query
        select runs.id, runs.status, false
        from public.workflow_runs as runs
        where runs.user_id = caller
            and runs.idempotency_key = p_idempotency_key;
    if found then
        return;
    end if;

    if (
        select pg_catalog.count(*)
        from public.workflow_runs as running
        where running.user_id = caller
            and running.status = 'running'
    ) >= max_running_runs then
        raise exception 'Too many workflow runs are running.'
            using errcode = '53400';
    end if;

    -- Not now(), which is the start of the transaction and so predates any
    -- wait for the lock.
    if (
        select pg_catalog.count(*)
        from public.workflow_runs as recent
        where recent.user_id = caller
            and recent.created_at
                > pg_catalog.clock_timestamp() - rate_window
    ) >= max_runs_per_window then
        raise exception 'Too many workflow runs were started recently.'
            using errcode = '54429';
    end if;

    -- Without a conflict target this covers both unique rules, and waits for a
    -- concurrent start to commit or roll back before deciding.
    return query
        insert into public.workflow_runs (
            user_id, workflow_id, workflow_name, workflow_revision,
            definition, input, idempotency_key
        )
        values (
            caller, p_workflow_id, workflow.name, workflow.revision,
            workflow.definition, p_input, p_idempotency_key
        )
        on conflict do nothing
        returning workflow_runs.id, workflow_runs.status, true;
    if found then
        return;
    end if;

    -- A concurrent request may have used the same key.
    return query
        select runs.id, runs.status, false
        from public.workflow_runs as runs
        where runs.user_id = caller
            and runs.idempotency_key = p_idempotency_key;
    if not found then
        raise exception 'The workflow is already running.'
            using errcode = '23505';
    end if;
end;
$$;

revoke all on function public.start_workflow_run(uuid, integer, text, uuid)
    from public, anon, authenticated, service_role;
grant execute on function public.start_workflow_run(uuid, integer, text, uuid)
    to authenticated;
