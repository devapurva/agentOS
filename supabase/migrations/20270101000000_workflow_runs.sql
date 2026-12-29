-- Day 20: workflow run history.
--
-- Stores each run of a workflow and the events the execution engine emits for
-- it. Nothing here executes a workflow, and no existing table is changed.
--
-- Clients can only read these tables. Every write goes through one of the
-- SECURITY DEFINER functions below, which run as their owner (the migration
-- role, which also owns the tables and so bypasses RLS). Each of them
-- therefore has to check ownership against auth.uid() itself.
--
-- Errors raised by the functions, for callers to tell apart by SQLSTATE:
--   28000  not signed in
--   P0002  no such workflow or run, or it belongs to someone else
--   55000  stale workflow revision, or the run has already ended
--   23505  the workflow already has a running run
--   23514  malformed event, or the input is too long
--   22023  event out of sequence
--   54000  the run's event limits are exhausted

create table public.workflow_runs (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users (id) on delete cascade,
    -- Null once the workflow is deleted. The snapshot below stays readable.
    workflow_id uuid,
    -- Snapshot of the workflow as it was started. It is copied from
    -- public.workflows, whose constraints have already validated it. The
    -- validator is not repeated here: checks run on every update, which means
    -- once per event, and a later validator must not reject old runs.
    workflow_name text not null check (
        pg_catalog.length(pg_catalog.btrim(workflow_name)) > 0
    ),
    workflow_revision integer not null check (workflow_revision >= 1),
    definition jsonb not null check (
        pg_catalog.jsonb_typeof(definition) = 'object'
    ),
    -- Counts code points. The engine applies the same limit in UTF-16 units,
    -- which is never more permissive.
    input text not null check (pg_catalog.length(input) <= 16000),
    status text not null default 'running'
        check (status in ('running', 'succeeded', 'failed', 'cancelled')),
    outputs jsonb,
    error_code text,
    error_message text,
    idempotency_key uuid not null,
    cancel_requested_at timestamptz,
    -- When the run last recorded progress.
    heartbeat_at timestamptz not null default pg_catalog.now(),
    -- Running totals for the event limits. Keeping them here avoids reading
    -- the whole history back for every event.
    last_seq integer not null default 0 check (last_seq between 0 and 402),
    event_bytes integer not null default 0
        check (event_bytes between 0 and 25165824),
    created_at timestamptz not null default pg_catalog.now(),
    started_at timestamptz not null default pg_catalog.now(),
    completed_at timestamptz,
    constraint workflow_runs_id_user_id_key unique (id, user_id),
    constraint workflow_runs_user_id_idempotency_key_key
        unique (user_id, idempotency_key),
    -- Only workflow_id is cleared, because user_id must stay set.
    constraint workflow_runs_workflow_user_fkey
        foreign key (workflow_id, user_id)
        references public.workflows (id, user_id)
        on delete set null (workflow_id),
    constraint workflow_runs_timestamps_check check (
        completed_at is null or completed_at >= started_at
    ),
    constraint workflow_runs_terminal_check check (
        case status
            when 'running' then
                completed_at is null
                and outputs is null
                and error_code is null
                and error_message is null
            when 'succeeded' then
                completed_at is not null
                and outputs is not null
                and pg_catalog.jsonb_typeof(outputs) = 'array'
                and error_code is null
                and error_message is null
            else
                completed_at is not null
                and outputs is null
                and error_code is not null
                and error_message is not null
                and (
                    status = 'failed'
                    or (
                        error_code = 'RUN_CANCELLED'
                        and cancel_requested_at is not null
                    )
                )
        end
    )
);

-- At most one running run per workflow.
create unique index workflow_runs_one_running_idx
    on public.workflow_runs (user_id, workflow_id)
    where status = 'running';

-- Lists a workflow's runs, and finds them when the workflow is deleted.
create index workflow_runs_workflow_id_created_at_idx
    on public.workflow_runs (workflow_id, created_at desc, id desc);

-- One row per engine event. The original event is
--   { runId: run_id, seq, timestamp: created_at, type, nodeId: node_id, payload }
-- without nodeId when node_id is null, and with created_at written as
-- Date.prototype.toISOString() does.
create table public.workflow_run_events (
    run_id uuid not null,
    user_id uuid not null,
    -- Assigned by the engine, never by the database.
    seq integer not null check (seq between 1 and 402),
    type text not null check (
        type in (
            'run.started',
            'node.started',
            'node.completed',
            'node.failed',
            'node.skipped',
            'run.succeeded',
            'run.failed'
        )
    ),
    node_id text,
    payload jsonb not null check (pg_catalog.jsonb_typeof(payload) = 'object'),
    -- The engine's timestamp, not the time of the insert. No default, so that
    -- it cannot be replaced by the insert time unnoticed.
    created_at timestamptz not null,
    primary key (run_id, seq),
    constraint workflow_run_events_run_user_fkey
        foreign key (run_id, user_id)
        references public.workflow_runs (id, user_id)
        on delete cascade,
    constraint workflow_run_events_node_id_check check (
        case
            when type in ('run.started', 'run.succeeded', 'run.failed')
                then node_id is null
            else node_id is not null and node_id <> ''
        end
    )
);

alter table public.workflow_runs enable row level security;
alter table public.workflow_run_events enable row level security;

-- Default privileges differ between projects and between the roles that run
-- migrations, so reset whatever the new tables inherited before granting.
revoke all privileges on table public.workflow_runs, public.workflow_run_events
    from public, anon, authenticated, service_role;
grant select on table public.workflow_runs, public.workflow_run_events
    to authenticated;

create policy "Workflow runs are readable by their owner"
    on public.workflow_runs for select to authenticated
    using ((select auth.uid()) = user_id);

create policy "Workflow run events are readable by their owner"
    on public.workflow_run_events for select to authenticated
    using ((select auth.uid()) = user_id);

-- The same rules as workflowEventSchema in the engine's events.ts, with one
-- addition: the timestamp must have the form toISOString() produces, because
-- any other could not be restored exactly from a timestamptz.
--
-- Conditions that depend on an earlier one are separate statements, because
-- SQL does not guarantee the evaluation order within an expression.
create function public.workflow_run_event_is_valid(event jsonb)
returns boolean
language plpgsql
stable
set search_path = ''
as $$
declare
    envelope text[] := array['runId', 'seq', 'timestamp', 'type', 'payload'];
    event_type text;
    payload jsonb;
    error jsonb;
    usage jsonb;
    item jsonb;
begin
    if event is null then
        return false;
    end if;
    if pg_catalog.jsonb_typeof(event) <> 'object' then
        return false;
    end if;
    if not (event ?& envelope) then
        return false;
    end if;
    if pg_catalog.jsonb_typeof(event -> 'runId') <> 'string'
        or pg_catalog.jsonb_typeof(event -> 'seq') <> 'number'
        or pg_catalog.jsonb_typeof(event -> 'timestamp') <> 'string'
        or pg_catalog.jsonb_typeof(event -> 'type') <> 'string'
        or pg_catalog.jsonb_typeof(event -> 'payload') <> 'object'
        or event ->> 'runId' = ''
        or event ->> 'timestamp' !~
            '^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d:[0-5]\d\.\d{3}Z$'
    then
        return false;
    end if;
    -- 9007199254740991 is Number.MAX_SAFE_INTEGER, the limit of z.int().
    if (event ->> 'seq')::numeric not between 1 and 9007199254740991
        or (event ->> 'seq')::numeric % 1 <> 0
        -- Dates such as February 30.
        or not pg_catalog.pg_input_is_valid(
            event ->> 'timestamp', 'pg_catalog.timestamptz'
        )
    then
        return false;
    end if;

    event_type := event ->> 'type';
    payload := event -> 'payload';

    if event_type in (
        'node.started', 'node.completed', 'node.failed', 'node.skipped'
    ) then
        if not (event ? 'nodeId') then
            return false;
        end if;
        if pg_catalog.jsonb_typeof(event -> 'nodeId') <> 'string'
            or event ->> 'nodeId' = ''
        then
            return false;
        end if;
        envelope := pg_catalog.array_append(envelope, 'nodeId');
    end if;
    if event - envelope <> '{}'::jsonb then
        return false;
    end if;

    if event_type = 'run.started' then
        if not (payload ?& array['input', 'nodeIds'])
            or payload - array['input', 'nodeIds'] <> '{}'::jsonb
        then
            return false;
        end if;
        if pg_catalog.jsonb_typeof(payload -> 'input') <> 'string'
            or pg_catalog.jsonb_typeof(payload -> 'nodeIds') <> 'array'
            or payload -> 'nodeIds' = '[]'::jsonb
        then
            return false;
        end if;
        for item in
            select entries.item
            from pg_catalog.jsonb_array_elements(payload -> 'nodeIds')
                as entries(item)
        loop
            if pg_catalog.jsonb_typeof(item) <> 'string'
                or item = '""'::jsonb
            then
                return false;
            end if;
        end loop;

    elsif event_type = 'node.started' then
        if not (payload ? 'input') or payload - 'input' <> '{}'::jsonb then
            return false;
        end if;
        if pg_catalog.jsonb_typeof(payload -> 'input') <> 'string' then
            return false;
        end if;

    elsif event_type = 'node.completed' then
        if not (payload ? 'output')
            or payload - array['output', 'branch', 'usage'] <> '{}'::jsonb
        then
            return false;
        end if;
        if pg_catalog.jsonb_typeof(payload -> 'output') <> 'string' then
            return false;
        end if;
        if payload ? 'branch' then
            if payload -> 'branch' not in ('"true"'::jsonb, '"false"'::jsonb)
            then
                return false;
            end if;
        end if;
        if payload ? 'usage' then
            usage := payload -> 'usage';
            if usage <> 'null'::jsonb then
                if pg_catalog.jsonb_typeof(usage) <> 'object' then
                    return false;
                end if;
                if not (
                        usage ?& array['inputTokens', 'outputTokens', 'totalTokens']
                    )
                    or usage - array['inputTokens', 'outputTokens', 'totalTokens']
                        <> '{}'::jsonb
                then
                    return false;
                end if;
                for item in
                    select entries.value
                    from pg_catalog.jsonb_each(usage) as entries
                loop
                    if pg_catalog.jsonb_typeof(item) not in ('null', 'number') then
                        return false;
                    end if;
                    if pg_catalog.jsonb_typeof(item) = 'number' then
                        if item::numeric not between 0 and 9007199254740991
                            or item::numeric % 1 <> 0
                        then
                            return false;
                        end if;
                    end if;
                end loop;
            end if;
        end if;

    elsif event_type = 'node.skipped' then
        if not (payload ? 'reason') or payload - 'reason' <> '{}'::jsonb then
            return false;
        end if;
        if payload -> 'reason' not in (
            '"branch_not_taken"'::jsonb, '"run_failed"'::jsonb
        ) then
            return false;
        end if;

    elsif event_type = 'run.succeeded' then
        if not (payload ? 'outputs') or payload - 'outputs' <> '{}'::jsonb then
            return false;
        end if;
        if pg_catalog.jsonb_typeof(payload -> 'outputs') <> 'array'
            or payload -> 'outputs' = '[]'::jsonb
        then
            return false;
        end if;
        for item in
            select entries.item
            from pg_catalog.jsonb_array_elements(payload -> 'outputs')
                as entries(item)
        loop
            if pg_catalog.jsonb_typeof(item) <> 'object' then
                return false;
            end if;
            if not (item ?& array['nodeId', 'output'])
                or item - array['nodeId', 'output'] <> '{}'::jsonb
            then
                return false;
            end if;
            if pg_catalog.jsonb_typeof(item -> 'nodeId') <> 'string'
                or pg_catalog.jsonb_typeof(item -> 'output') <> 'string'
            then
                return false;
            end if;
        end loop;

    elsif event_type in ('node.failed', 'run.failed') then
        if event_type = 'run.failed' then
            if not (payload ? 'nodeId') then
                return false;
            end if;
            if pg_catalog.jsonb_typeof(payload -> 'nodeId') <> 'string' then
                return false;
            end if;
            payload := payload - 'nodeId';
        end if;
        if not (payload ? 'error') or payload - 'error' <> '{}'::jsonb then
            return false;
        end if;
        error := payload -> 'error';
        if pg_catalog.jsonb_typeof(error) <> 'object' then
            return false;
        end if;
        if not (error ?& array['code', 'message'])
            or error - array['code', 'message'] <> '{}'::jsonb
        then
            return false;
        end if;
        if pg_catalog.jsonb_typeof(error -> 'code') <> 'string'
            or pg_catalog.jsonb_typeof(error -> 'message') <> 'string'
        then
            return false;
        end if;

    else
        return false;
    end if;

    return true;
end;
$$;

-- Only called by append_workflow_run_event(), as its owner.
revoke all on function public.workflow_run_event_is_valid(jsonb)
    from public, anon, authenticated, service_role;

-- Starts a run from the saved workflow. The definition is read here rather
-- than accepted from the caller, and p_expected_revision ties it to the
-- revision the caller has checked.
--
-- A repeated idempotency key returns the original run, whatever the other
-- arguments are. Only the caller that gets created = true may execute it.
create function public.start_workflow_run(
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
begin
    if caller is null then
        raise exception 'Authentication is required.' using errcode = '28000';
    end if;

    -- First, so that a retry still finds its run after the workflow has been
    -- edited or deleted.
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

-- Appends the next engine event and returns the run's status afterwards. A
-- terminal event ends the run in the same transaction.
--
-- Limits, all taken from the engine's own:
--   Events: 402. A workflow has at most 200 nodes (WORKFLOW_MAX_NODES), each
--   emitting node.started and node.completed, plus run.started and one
--   terminal event: 1 + 2 * 200 + 1.
--   Bytes: 24 MiB of event text per run, measured as octet_length() of the
--   jsonb text, which is also what is stored.
--
-- Terminal reservation. Events that are not terminal may not use the last
-- terminal_reserve bytes, so that the event that ends a run can always be
-- stored. It is the size of the largest run.succeeded that the engine can
-- emit, the largest terminal event whose size the engine bounds:
--   outputs: at most 199, since a workflow has at most 200 nodes and exactly
--     one is the input node;
--   each output: at most ENGINE_MAX_TEXT_LENGTH = 16000 UTF-16 units, and at
--     most 6 bytes per unit, which is what jsonb writes for a control
--     character such as U+0001 ("\u0001"). Other characters take no more: a
--     character outside the BMP is two units and four bytes;
--   each nodeId: at most WORKFLOW_ID_MAX_LENGTH = 64 units, so 384 bytes;
--   each entry adds 28 bytes of JSON, a separator adds 2, and the rest of the
--   event (seq 402, a 36-character run ID and a 24-character timestamp)
--   adds 155:
--   199 * (16000 * 6 + 64 * 6 + 28) + 198 * 2 + 155 = 19186539 bytes.
-- This leaves 25165824 - 19186539 = 5979285 bytes for the other events.
-- A terminal event larger than the reservation cannot come from the engine and
-- is refused.
--
-- A failed run ends differently: node.failed, a node.skipped for each node
-- after it (reason run_failed) and then run.failed, which repeats the error of
-- node.failed. No success is possible after a failure, so these events may use
-- the reservation. node.failed is accepted only if the room it leaves
-- is enough for them: a copy of itself, and 199 skips of at most 567 bytes
-- each (a 64-unit nodeId of 384 bytes, and 183 bytes of JSON). Everything
-- before node.failed stayed out of the reservation, so the events that follow
-- always fit. The engine does not limit the length of an error, so a handler
-- has to: a node.failed that is too large for this is refused, and its run
-- then ends only as interrupted.
--
-- The row lock is held until the transaction ends, so the checks, the insert
-- and the totals are one step for every concurrent writer.
create function public.append_workflow_run_event(p_run_id uuid, p_event jsonb)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    caller uuid := auth.uid();
    run record;
    event_type text;
    payload jsonb;
    new_seq integer;
    event_bytes bigint;
    new_bytes bigint;
    needed bigint;
    new_status text := 'running';
    max_events constant integer := 402;
    max_bytes constant integer := 25165824;
    terminal_reserve constant integer := 19186539;
    skipped_max constant integer := 567;
    -- Not now(), which would predate any wait for the lock.
    recorded_at timestamptz;
begin
    if caller is null then
        raise exception 'Authentication is required.' using errcode = '28000';
    end if;

    select runs.status, runs.last_seq, runs.event_bytes, runs.cancel_requested_at
    into run
    from public.workflow_runs as runs
    where runs.id = p_run_id
        and runs.user_id = caller
    for update;
    if not found then
        raise exception 'The run was not found.' using errcode = 'P0002';
    end if;
    if run.status <> 'running' then
        raise exception 'The run has already ended.' using errcode = '55000';
    end if;

    if not public.workflow_run_event_is_valid(p_event) then
        raise exception 'The event is malformed.' using errcode = '23514';
    end if;
    if p_event ->> 'runId' <> p_run_id::text then
        raise exception 'The event belongs to another run.'
            using errcode = '23514';
    end if;

    event_type := p_event ->> 'type';
    payload := p_event -> 'payload';
    new_seq := run.last_seq + 1;
    if (p_event ->> 'seq')::numeric <> new_seq then
        raise exception 'Expected event %.', new_seq using errcode = '22023';
    end if;
    if (new_seq = 1) <> (event_type = 'run.started') then
        raise exception 'A run must start with run.started, exactly once.'
            using errcode = '22023';
    end if;

    event_bytes := pg_catalog.octet_length(p_event::text);
    new_bytes := run.event_bytes::bigint + event_bytes;
    needed := case
        -- The reservation is for these.
        when event_type in ('run.succeeded', 'run.failed') then new_bytes
        when event_type = 'node.skipped' and payload ->> 'reason' = 'run_failed'
            then new_bytes
        -- Leaves room for what must follow a failure.
        when event_type = 'node.failed'
            then new_bytes + event_bytes + 199::bigint * skipped_max
        else new_bytes + terminal_reserve
    end;
    if new_seq > max_events
        or needed > max_bytes
        or (
            event_type in ('run.succeeded', 'run.failed')
            and event_bytes > terminal_reserve
        )
    then
        raise exception 'The run has too much event data.'
            using errcode = '54000';
    end if;

    insert into public.workflow_run_events (
        run_id, user_id, seq, type, node_id, payload, created_at
    )
    values (
        p_run_id, caller, new_seq, event_type, p_event ->> 'nodeId', payload,
        (p_event ->> 'timestamp')::timestamptz
    );

    -- The engine reports a cancellation as a failure with RUN_CANCELLED. It is
    -- one only if the user asked for it. RUN_TIMEOUT is always a failure.
    if event_type = 'run.succeeded' then
        new_status := 'succeeded';
    elsif event_type = 'run.failed' then
        new_status := case
            when payload -> 'error' ->> 'code' = 'RUN_CANCELLED'
                and run.cancel_requested_at is not null
                then 'cancelled'
            else 'failed'
        end;
    end if;

    recorded_at := pg_catalog.clock_timestamp();
    update public.workflow_runs as runs
    set last_seq = new_seq,
        event_bytes = new_bytes,
        heartbeat_at = recorded_at,
        status = new_status,
        completed_at = case when new_status <> 'running' then recorded_at end,
        -- Null unless the event is the terminal one that carries them.
        outputs = case
            when event_type = 'run.succeeded' then payload -> 'outputs'
        end,
        error_code = case
            when event_type = 'run.failed' then payload -> 'error' ->> 'code'
        end,
        error_message = case
            when event_type = 'run.failed' then payload -> 'error' ->> 'message'
        end
    where runs.id = p_run_id;

    return new_status;
end;
$$;

revoke all on function public.append_workflow_run_event(uuid, jsonb)
    from public, anon, authenticated, service_role;
grant execute on function public.append_workflow_run_event(uuid, jsonb)
    to authenticated;

-- Records that the user wants the run to stop, and returns its status. The run
-- is still running afterwards: it ends when the engine reports how it ended,
-- which may be a success if it finished first. A run that has already ended is
-- left as it is.
create function public.request_workflow_run_cancel(p_run_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    caller uuid := auth.uid();
    current_status text;
begin
    if caller is null then
        raise exception 'Authentication is required.' using errcode = '28000';
    end if;

    select runs.status
    into current_status
    from public.workflow_runs as runs
    where runs.id = p_run_id
        and runs.user_id = caller
    for update;
    if not found then
        raise exception 'The run was not found.' using errcode = 'P0002';
    end if;

    if current_status = 'running' then
        -- Repeated requests keep the time of the first.
        update public.workflow_runs as runs
        set cancel_requested_at = pg_catalog.clock_timestamp()
        where runs.id = p_run_id
            and runs.cancel_requested_at is null;
    end if;

    return current_status;
end;
$$;

revoke all on function public.request_workflow_run_cancel(uuid)
    from public, anon, authenticated, service_role;
grant execute on function public.request_workflow_run_cancel(uuid)
    to authenticated;

-- Fails a run whose process died, and returns the run's status. Without this,
-- such a run would stay running and block its workflow for good, since only
-- one run may be running. Nothing calls it automatically and nothing resumes.
--
-- The caller cannot decide that a run is dead: a run that has recorded an
-- event in the last 15 minutes is left alone. If a slower one turns out to be
-- alive, its next event is refused. No event is stored, because the engine
-- emitted none, so replaying the history still ends in a running state.
create function public.mark_workflow_run_interrupted(p_run_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    caller uuid := auth.uid();
    run record;
    marked_at timestamptz;
begin
    if caller is null then
        raise exception 'Authentication is required.' using errcode = '28000';
    end if;

    select runs.status, runs.heartbeat_at
    into run
    from public.workflow_runs as runs
    where runs.id = p_run_id
        and runs.user_id = caller
    for update;
    if not found then
        raise exception 'The run was not found.' using errcode = 'P0002';
    end if;

    marked_at := pg_catalog.clock_timestamp();
    if run.status <> 'running'
        or run.heartbeat_at > marked_at - interval '15 minutes'
    then
        return run.status;
    end if;

    update public.workflow_runs as runs
    set status = 'failed',
        error_code = 'RUN_INTERRUPTED',
        error_message = 'The run stopped unexpectedly.',
        completed_at = marked_at
    where runs.id = p_run_id;

    return 'failed';
end;
$$;

revoke all on function public.mark_workflow_run_interrupted(uuid)
    from public, anon, authenticated, service_role;
grant execute on function public.mark_workflow_run_interrupted(uuid)
    to authenticated;
