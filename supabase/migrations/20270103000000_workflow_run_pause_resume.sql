-- Day 22: durable pause, resume and human approval of workflow runs.
--
-- The engine can now stop a run at a node boundary or at an approval node,
-- and continue it later from its stored history. This migration gives the
-- database what that needs. Nothing here executes a workflow, and
-- WORKFLOW_EXECUTION_ENABLED stays off. The TypeScript repository, executor
-- and API call the functions defined here; the old two-argument
-- append_workflow_run_event is dropped below.
--
-- Clients still only read. Every write goes through a SECURITY DEFINER
-- function that checks ownership against auth.uid() itself, as before.
--
-- Run lifecycle
--   running    an executor holds the lease, or nobody does: a running run
--              whose lease is absent or expired is interrupted, and is
--              recovered by claiming it again. That is not a stored state.
--   paused     stopped for pause_reason:
--                manual    the user asked (request_workflow_run_pause) and the
--                          engine stopped at the next node boundary;
--                approval  an approval node is waiting. It is waiting for a
--                          decision while approval_decision is null.
--   succeeded, failed, cancelled   as before. Terminal runs hold no lease, no
--              pause and no approval state (workflow_runs_state_check).
--
-- Execution lease
--   claim_workflow_run_execution is the one way to start executing a run,
--   continue a paused one or recover an interrupted one. Competing claims are
--   serialised by the row lock, and a successful claim replaces
--   lease_token. Every append and renewal must present the current token, so
--   an executor that lost its lease cannot write. The token must also be
--   unexpired: once lease_expires_at has passed, the token authorises nothing
--   (55L01), even if no other executor has claimed the run yet. Only a claim
--   can take a run whose lease has expired.
--   The first event after a claim that resumes a run must be run.resumed with
--   the reason the claim returned (resume_reason).
--
-- Errors raised by the functions, for callers to tell apart by SQLSTATE. The
-- first nine are as before; the codes below them are new.
--   28000  not signed in
--   P0002  no such workflow or run, or it belongs to someone else
--   55000  stale workflow revision, or the run has already ended
--   23505  the workflow already has an active run
--   23514  malformed event, or the input is too long, or a bad argument
--   22023  event out of sequence, or not allowed in the run's state
--   54000  the run's event limits are exhausted, or the workflow has too many
--          approval nodes
--   53400  the user already has the most active runs allowed
--   54429  the user has created too many runs recently
--   55006  another executor holds a live lease on the run
--   55L01  the lease token is not the run's current one, or its lease expired
--   55L02  no approval is waiting for a decision at that node
--   55L03  the approval already has a different decision
--   54430  the run used up its pauses or recoveries
--   23503  a workflow with runs that have not ended cannot be deleted
--
-- Limits (each also stated where it is enforced):
--   events   448 = 402 + 4 * 5 + 2 * 10 + 2 * 3. A workflow has at most 200
--            nodes, each emitting node.started and node.completed, plus
--            run.started and one terminal event: 402. On top of that:
--            an approval node adds node.waiting, run.paused, approval.decided
--            and run.resumed (4), and a workflow has at most 5 of them;
--            a manual pause adds run.paused and run.resumed (2), at most 10;
--            a recovery adds run.resumed and a second node.started of the
--            node that was in flight (2), at most 3.
--            Each budget is checked where its transition is entered, never
--            when the transition's own events are appended, so that an event
--            the engine has already decided to emit is not refused for count.
--   bytes    25165824 and the terminal reservation, unchanged. Non-terminal
--            events additionally leave room for what is already owed, see
--            workflow_run_store_event.
--   active   3 runs per user in status running or paused, counted under the
--            per-user lock of start_workflow_run. A paused run therefore keeps
--            its slot, which is what guarantees that a run can always pause
--            and resume: neither changes the count.

-- The constraints that mention the old limits or statuses are replaced. Their
-- names are the ones PostgreSQL gave the inline definitions.
alter table public.workflow_runs
    drop constraint workflow_runs_status_check,
    drop constraint workflow_runs_last_seq_check,
    drop constraint workflow_runs_terminal_check;
alter table public.workflow_run_events
    drop constraint workflow_run_events_seq_check,
    drop constraint workflow_run_events_type_check,
    drop constraint workflow_run_events_node_id_check;

alter table public.workflow_runs
    add column pause_reason text,
    -- The approval node that has started waiting and is not finished.
    add column waiting_node_id text,
    add column approval_decision text,
    -- A pause the user asked for and the engine has not carried out yet.
    add column pause_requested_at timestamptz,
    -- What the budgets have used. They only grow.
    add column pause_count smallint not null default 0,
    add column recovery_count smallint not null default 0,
    add column wait_count smallint not null default 0,
    -- The reason the next event must carry, as run.resumed, after a claim.
    add column resume_reason text,
    -- Secret: whoever has it may write events. Not readable by clients.
    add column lease_token uuid,
    -- Secret: lets a retried claim get its own token back.
    add column lease_claim_key uuid,
    add column lease_expires_at timestamptz,
    add column paused_at timestamptz;

alter table public.workflow_runs
    add constraint workflow_runs_status_check check (
        status in ('running', 'paused', 'succeeded', 'failed', 'cancelled')
    ),
    add constraint workflow_runs_last_seq_check check (
        last_seq between 0 and 448
    ),
    add constraint workflow_runs_pause_reason_check check (
        pause_reason in ('manual', 'approval')
    ),
    add constraint workflow_runs_approval_decision_check check (
        approval_decision in ('approved', 'rejected')
    ),
    add constraint workflow_runs_resume_reason_check check (
        resume_reason in ('paused', 'interrupted')
    ),
    -- Node IDs are at most 64 characters, which the event reservations assume.
    add constraint workflow_runs_waiting_node_id_check check (
        pg_catalog.length(waiting_node_id) between 1 and 64
    ),
    add constraint workflow_runs_pause_count_check check (
        pause_count between 0 and 10
    ),
    add constraint workflow_runs_recovery_count_check check (
        recovery_count between 0 and 3
    ),
    add constraint workflow_runs_wait_count_check check (wait_count between 0 and 5),
    add constraint workflow_runs_terminal_check check (
        case status
            when 'running' then
                completed_at is null
                and outputs is null
                and error_code is null
                and error_message is null
            when 'paused' then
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
    ),
    -- What can and cannot be true together. Every term is a boolean that is
    -- never null, because a CHECK passes on null.
    add constraint workflow_runs_state_check check (
        (approval_decision is null or waiting_node_id is not null)
        and (lease_token is null) = (lease_expires_at is null)
        and (lease_claim_key is null or lease_token is not null)
        and (
            resume_reason is null
            or (status = 'running' and lease_token is not null)
        )
        and case status
            when 'paused' then
                pause_reason is not null
                and paused_at is not null
                and lease_token is null
                and pause_requested_at is null
                -- An approval pause has a waiting node; a manual one cannot.
                and (pause_reason = 'approval') = (waiting_node_id is not null)
            when 'running' then
                paused_at is null
                -- Between a claim of a paused run and its run.resumed.
                and (
                    pause_reason is null
                    or resume_reason is not distinct from 'paused'
                )
            else
                lease_token is null
                and lease_expires_at is null
                and lease_claim_key is null
                and pause_reason is null
                and waiting_node_id is null
                and approval_decision is null
                and pause_requested_at is null
                and resume_reason is null
                and paused_at is null
        end
    );

alter table public.workflow_run_events
    add constraint workflow_run_events_seq_check check (seq between 1 and 448),
    add constraint workflow_run_events_type_check check (
        type in (
            'run.started',
            'node.started',
            'node.waiting',
            'approval.decided',
            'node.completed',
            'node.failed',
            'node.skipped',
            'run.paused',
            'run.resumed',
            'run.succeeded',
            'run.failed'
        )
    ),
    add constraint workflow_run_events_node_id_check check (
        case
            when type in (
                'run.started', 'run.paused', 'run.resumed',
                'run.succeeded', 'run.failed'
            ) then node_id is null
            else node_id is not null and node_id <> ''
        end
    );

-- At most one active run per workflow: a paused run keeps its workflow.
drop index public.workflow_runs_one_running_idx;
create unique index workflow_runs_one_active_idx
    on public.workflow_runs (user_id, workflow_id)
    where status in ('running', 'paused');

-- Counts a user's active runs without reading the rest.
create index workflow_runs_user_active_idx
    on public.workflow_runs (user_id)
    where status in ('running', 'paused');

-- The lease token lets whoever holds it write events, so a client may not read
-- it. A table-level grant would include every column added later, so it is
-- replaced by one that names them. A client that asks for every column now
-- gets "permission denied", which is intended.
revoke select on table public.workflow_runs from authenticated;
grant select (
    id, user_id, workflow_id, workflow_name, workflow_revision, definition,
    input, status, outputs, error_code, error_message, idempotency_key,
    cancel_requested_at, heartbeat_at, last_seq, event_bytes, created_at,
    started_at, completed_at, pause_reason, waiting_node_id,
    approval_decision, pause_requested_at, pause_count, recovery_count,
    wait_count, resume_reason, lease_expires_at, paused_at
) on table public.workflow_runs to authenticated;

-- The validator, extended. The same rules as workflowEventSchema in the
-- engine's events.ts, with one addition: the timestamp must have the form
-- toISOString() produces. The four new events are exactly the engine's:
--   node.waiting      node event, payload {}
--   approval.decided  node event, payload {decision: approved | rejected}
--   run.paused        run event, payload {reason: manual | approval}
--   run.resumed       run event, payload {reason: paused | interrupted}
-- Everything else is as in 20270101000000_workflow_runs.sql.
create or replace function public.workflow_run_event_is_valid(event jsonb)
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
        'node.started', 'node.waiting', 'approval.decided',
        'node.completed', 'node.failed', 'node.skipped'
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

    elsif event_type = 'node.waiting' then
        if payload <> '{}'::jsonb then
            return false;
        end if;

    elsif event_type = 'approval.decided' then
        if not (payload ? 'decision') or payload - 'decision' <> '{}'::jsonb
        then
            return false;
        end if;
        if payload -> 'decision' not in (
            '"approved"'::jsonb, '"rejected"'::jsonb
        ) then
            return false;
        end if;

    elsif event_type = 'run.paused' then
        if not (payload ? 'reason') or payload - 'reason' <> '{}'::jsonb then
            return false;
        end if;
        if payload -> 'reason' not in (
            '"manual"'::jsonb, '"approval"'::jsonb
        ) then
            return false;
        end if;

    elsif event_type = 'run.resumed' then
        if not (payload ? 'reason') or payload - 'reason' <> '{}'::jsonb then
            return false;
        end if;
        if payload -> 'reason' not in (
            '"paused"'::jsonb, '"interrupted"'::jsonb
        ) then
            return false;
        end if;

    else
        return false;
    end if;

    return true;
end;
$$;
revoke all on function public.workflow_run_event_is_valid(jsonb)
    from public, anon, authenticated, service_role;

-- An engine timestamp, for the events that the database writes itself.
create function public.workflow_run_timestamp()
returns text
language sql
volatile
set search_path = ''
as $$
    select pg_catalog.to_char(
        pg_catalog.clock_timestamp() at time zone 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
    );
$$;

revoke all on function public.workflow_run_timestamp()
    from public, anon, authenticated, service_role;

-- Ends a run as cancelled without an event. The engine has no event for a
-- cancellation while nobody is executing, and replaying such a history still
-- ends where it stopped, as with mark_workflow_run_interrupted. The caller
-- holds the row lock.
create function public.workflow_run_cancel_now(p_run_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
    cancelled_at timestamptz := pg_catalog.clock_timestamp();
begin
    update public.workflow_runs as runs
    set status = 'cancelled',
        error_code = 'RUN_CANCELLED',
        error_message = 'The run was cancelled.',
        completed_at = cancelled_at,
        heartbeat_at = cancelled_at,
        cancel_requested_at = coalesce(runs.cancel_requested_at, cancelled_at),
        outputs = null,
        lease_token = null,
        lease_expires_at = null,
        lease_claim_key = null,
        pause_reason = null,
        waiting_node_id = null,
        approval_decision = null,
        pause_requested_at = null,
        resume_reason = null,
        paused_at = null
    where runs.id = p_run_id;
end;
$$;

revoke all on function public.workflow_run_cancel_now(uuid)
    from public, anon, authenticated, service_role;

-- Checks an event against the run's sequence and limits, and stores it. It
-- returns the run's new sequence number and byte total, and changes nothing
-- else: what the event means for the run is the caller's business. The caller
-- has locked the run and has validated the event with
-- workflow_run_event_is_valid.
--
-- Limits. Events: 448, derived at the top of this file. Bytes: 24 MiB of event
-- text per run, measured as octet_length() of the jsonb text, which is also
-- what is stored.
--
-- Terminal reservation, unchanged. Events that are not terminal may not use the
-- last terminal_reserve bytes, so that the event that ends a run can always be
-- stored. It is the size of the largest run.succeeded that the engine can emit:
--   199 * (16000 * 6 + 64 * 6 + 28) + 198 * 2 + 155 = 19186539 bytes
-- (at most 199 outputs, each at most 16000 units of at most 6 bytes, a node ID
-- of at most 64 units of 6 bytes, 28 bytes of JSON per entry, 2 per separator
-- and 155 for the rest of the event; a sequence number of up to 448 has the
-- same three digits as 402, so the figure is unchanged). That leaves
-- 25165824 - 19186539 = 5979285 bytes for the other events.
--
-- A failed run ends differently, as before: node.failed, a node.skipped for
-- each node after it and then run.failed may use the reservation, and
-- node.failed is accepted only if the room it leaves is enough for them.
--
-- Reservations for what the run already owes. An event that the engine has
-- decided on must not be refused for size after the event that made it
-- necessary was accepted, so the event that creates the obligation checks for
-- it, and every later check is then met without further ado. The sizes are the
-- largest the events can have, with node IDs of 64 units of 6 bytes (384):
--   run.resumed 163, run.paused 159, approval.decided 565,
--   node.completed of an approval 96553: its output is at most the input of
--     16000 units of 6 bytes, plus 384 for the node ID and 169 of JSON;
--     node.started, which carries the same text, is 96550.
--   - Every event other than those of a failed run leaves resume_slack, 163
--     for each recovery the run has left: run.resumed when it is recovered.
--   - node.started also leaves, for each recovery left, a second copy of
--     itself, because recovering the node starts it again.
--   - node.waiting leaves 97440 = 159 + 565 + 163 + 96553: the pause, the
--     decision, the resume and the completion that the approval will need.
--   - run.paused (manual) leaves 163 for the run.resumed that must follow.
-- The completion of an approval is refused if it is larger than 96553, which
-- the engine cannot produce, so that the reservation is a promise.
--   - node.started of an approval node (a node of type approval in the run's
--     definition) also leaves what its own node.waiting will need: that event,
--     at most 539 bytes (a 64-unit node ID of 384 bytes and 155 of JSON), and
--     the 97440 above. Without it the start would be accepted and the wait
--     refused, and the run could not pause. This adds to the copies for
--     recoveries, because a recovery repeats node.started and then the same
--     wait follows.
--   - While a pause is requested and not yet written, every other event that
--     is not the end of the run leaves 322 = 159 + 163: the run.paused that
--     request_workflow_run_pause checked for, and its run.resumed. Otherwise
--     the events between the request and the pause could use the room up.
--   - A run that has recorded node.failed ends as failed, and may use the
--     terminal reservation for the skips and run.failed that follow. node.failed
--     therefore also leaves resume_slack, and run.resumed, the one event a
--     recovery needs, is then checked against the limit alone: the room it
--     uses was left for it by node.failed, so it takes nothing that another
--     event was promised.
create function public.workflow_run_store_event(
    p_run public.workflow_runs,
    p_event jsonb
)
returns table (stored_seq integer, stored_bytes bigint)
language plpgsql
set search_path = ''
as $$
declare
    event_type text := p_event ->> 'type';
    payload jsonb := p_event -> 'payload';
    new_seq integer := p_run.last_seq + 1;
    event_bytes bigint := pg_catalog.octet_length(p_event::text);
    new_bytes bigint;
    needed bigint;
    resume_slack bigint;
    pause_owed bigint;
    approval_start boolean := false;
    failed_run boolean := false;
    max_events constant integer := 448;
    max_bytes constant integer := 25165824;
    terminal_reserve constant integer := 19186539;
    skipped_max constant integer := 567;
    max_recoveries constant integer := 3;
    resumed_max constant integer := 163;
    approval_reserve constant integer := 97440;
    approval_completion_max constant integer := 96553;
    waiting_max constant integer := 539;
    paused_max constant integer := 159;
begin
    if p_event ->> 'runId' <> p_run.id::text then
        raise exception 'The event belongs to another run.'
            using errcode = '23514';
    end if;
    if (p_event ->> 'seq')::numeric <> new_seq then
        raise exception 'Expected event %.', new_seq using errcode = '22023';
    end if;
    if (new_seq = 1) <> (event_type = 'run.started') then
        raise exception 'A run must start with run.started, exactly once.'
            using errcode = '22023';
    end if;

    new_bytes := p_run.event_bytes::bigint + event_bytes;
    resume_slack := (max_recoveries - p_run.recovery_count)::bigint * resumed_max;
    pause_owed := case
        when p_run.pause_requested_at is not null then paused_max + resumed_max
        else 0
    end;
    if event_type = 'node.started' then
        approval_start := exists (
            select 1
            from pg_catalog.jsonb_array_elements(p_run.definition -> 'nodes')
                as entries(item)
            where entries.item ->> 'id' = p_event ->> 'nodeId'
                and entries.item ->> 'type' = 'approval'
        );
    elsif event_type = 'run.resumed' then
        failed_run := exists (
            select 1
            from public.workflow_run_events as events
            where events.run_id = p_run.id
                and events.type = 'node.failed'
        );
    end if;
    needed := case
        -- The reservation is for these.
        when event_type in ('run.succeeded', 'run.failed') then new_bytes
        when event_type = 'node.skipped' and payload ->> 'reason' = 'run_failed'
            then new_bytes
        -- Leaves room for what must follow a failure.
        when event_type = 'node.failed'
            then new_bytes + event_bytes + 199::bigint * skipped_max
                + resume_slack
        -- What a recovery of a failing run needs was left by node.failed.
        when failed_run then new_bytes
        when event_type = 'node.started'
            then new_bytes + terminal_reserve + resume_slack + pause_owed
                + (max_recoveries - p_run.recovery_count)::bigint * event_bytes
                + case
                    when approval_start then waiting_max + approval_reserve
                    else 0
                end
        when event_type = 'node.waiting'
            then new_bytes + terminal_reserve + resume_slack + approval_reserve
        when event_type = 'run.paused' and payload ->> 'reason' = 'manual'
            then new_bytes + terminal_reserve + resume_slack + resumed_max
        -- The pause of an approval ends the request for a manual one.
        when event_type = 'run.paused'
            then new_bytes + terminal_reserve + resume_slack
        else new_bytes + terminal_reserve + resume_slack + pause_owed
    end;
    if new_seq > max_events
        or needed > max_bytes
        or (
            event_type in ('run.succeeded', 'run.failed')
            and event_bytes > terminal_reserve
        )
        or (
            event_type = 'node.completed'
            and p_event ->> 'nodeId' is not distinct from p_run.waiting_node_id
            and event_bytes > approval_completion_max
        )
    then
        raise exception 'The run has too much event data.'
            using errcode = '54000';
    end if;

    insert into public.workflow_run_events (
        run_id, user_id, seq, type, node_id, payload, created_at
    )
    values (
        p_run.id, p_run.user_id, new_seq, event_type, p_event ->> 'nodeId',
        payload, (p_event ->> 'timestamp')::timestamptz
    );

    return query select new_seq, new_bytes;
end;
$$;

revoke all on function public.workflow_run_store_event(public.workflow_runs, jsonb)
    from public, anon, authenticated, service_role;

-- Starts a run from the saved workflow, as in 20270102000000. What changes:
--   - the concurrency limit counts active runs, which are running or paused;
--   - a workflow with more than 5 approval nodes is refused (54000), because
--     the event limit assumes it;
--   - the unique rule is now one active run per workflow.
-- The signature, the return type and the grants are as before. A run is
-- created with no lease: the caller that gets created = true claims it with
-- claim_workflow_run_execution before it writes the first event.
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
    max_active_runs constant integer := 3;
    max_approval_nodes constant integer := 5;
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
    if (
        select pg_catalog.count(*)
        from pg_catalog.jsonb_array_elements(workflow.definition -> 'nodes')
            as entries(item)
        where entries.item ->> 'type' = 'approval'
    ) > max_approval_nodes then
        raise exception 'The workflow has too many approval nodes.'
            using errcode = '54000';
    end if;

    -- The per-user limit. The lock is released when the transaction ends. A
    -- hash collision between two users only makes them wait for each other.
    perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('workflow_runs:' || caller::text, 0)
    );

    -- Again, now that no other start of this user is in progress.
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
        from public.workflow_runs as active
        where active.user_id = caller
            and active.status in ('running', 'paused')
    ) >= max_active_runs then
        raise exception 'Too many workflow runs are active.'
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

-- Appends the next engine event and returns the run's status afterwards. The
-- function without a lease token is dropped, so that no way to write events
-- is left unfenced.
--
-- The caller must hold the run's current lease (55L01 otherwise). Besides the
-- rules of workflow_run_store_event, the run's state decides what is allowed:
--   - after a claim that resumes, only run.resumed with the claim's reason;
--     run.resumed at any other time is refused;
--   - approval.decided is refused: only decide_workflow_run_approval writes it;
--   - node.waiting needs a budget left (54430) and nothing waiting already;
--   - while an approval waits, only its run.paused, and then, once it has a
--     decision, its completion (approved) or its failure with
--     APPROVAL_REJECTED (rejected), with nothing but an output on a
--     completion;
--   - run.paused (approval) needs a waiting approval without a decision, and
--     run.paused (manual) needs a pause that the user requested and budget.
-- This does not replay the history: the engine does that, and reconstructRun
-- checks what is stored. The state kept here is what the limits and the
-- claim depend on.
drop function public.append_workflow_run_event(uuid, jsonb);

create function public.append_workflow_run_event(
    p_run_id uuid,
    p_event jsonb,
    p_lease_token uuid
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    caller uuid := auth.uid();
    run public.workflow_runs;
    stored record;
    event_type text;
    payload jsonb;
    event_node text;
    new_status text := 'running';
    waiting_after text;
    decision_after text;
    pause_reason_after text;
    resume_reason_after text;
    pause_increment integer := 0;
    wait_increment integer := 0;
    lease_ttl constant interval := interval '6 minutes';
    max_pauses constant integer := 10;
    max_waits constant integer := 5;
    -- Not now(), which would predate any wait for the lock.
    recorded_at timestamptz;
begin
    if caller is null then
        raise exception 'Authentication is required.' using errcode = '28000';
    end if;

    select * into run
    from public.workflow_runs as runs
    where runs.id = p_run_id
        and runs.user_id = caller
    for update;
    if not found then
        raise exception 'The run was not found.' using errcode = 'P0002';
    end if;
    if run.status not in ('running', 'paused') then
        raise exception 'The run has already ended.' using errcode = '55000';
    end if;
    -- A paused run has no lease, so nothing can be written to it here. An
    -- expired lease authorises nothing, even if it has not been replaced.
    if run.lease_token is null
        or p_lease_token is distinct from run.lease_token
        or run.lease_expires_at <= pg_catalog.clock_timestamp()
    then
        raise exception 'The run is no longer held by this executor.'
            using errcode = '55L01';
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
    event_node := p_event ->> 'nodeId';
    if (p_event ->> 'seq')::numeric <> run.last_seq + 1 then
        raise exception 'Expected event %.', run.last_seq + 1
            using errcode = '22023';
    end if;

    waiting_after := run.waiting_node_id;
    decision_after := run.approval_decision;
    pause_reason_after := run.pause_reason;
    resume_reason_after := run.resume_reason;

    if run.resume_reason is not null then
        if event_type <> 'run.resumed'
            or payload ->> 'reason' <> run.resume_reason
        then
            raise exception 'The run must record that it resumed first.'
                using errcode = '22023';
        end if;
    elsif event_type = 'run.resumed' then
        raise exception 'The run was not resumed by a claim.'
            using errcode = '22023';
    end if;

    if event_type = 'approval.decided' then
        raise exception 'A decision is recorded by its own function.'
            using errcode = '22023';
    end if;

    if run.waiting_node_id is not null and not (
        event_type = 'run.resumed'
        or (
            event_type = 'run.paused'
            and payload ->> 'reason' = 'approval'
            and run.approval_decision is null
        )
        or (
            event_type in ('node.completed', 'node.failed')
            and event_node = run.waiting_node_id
            and run.approval_decision is not null
        )
    ) then
        raise exception 'An approval is waiting.' using errcode = '22023';
    end if;

    if event_type = 'node.waiting' then
        if run.wait_count >= max_waits then
            raise exception 'The run has used all its approvals.'
                using errcode = '54430';
        end if;
        waiting_after := event_node;
        wait_increment := 1;

    elsif event_type = 'run.paused' then
        if payload ->> 'reason' = 'approval' then
            if run.waiting_node_id is null then
                raise exception 'No approval is waiting.' using errcode = '22023';
            end if;
        else
            if run.pause_requested_at is null then
                raise exception 'No pause was requested.' using errcode = '22023';
            end if;
            if run.pause_count >= max_pauses then
                raise exception 'The run has used all its pauses.'
                    using errcode = '54430';
            end if;
            pause_increment := 1;
        end if;
        new_status := 'paused';
        pause_reason_after := payload ->> 'reason';

    elsif event_type = 'run.resumed' then
        pause_reason_after := null;
        resume_reason_after := null;

    elsif event_type in ('node.completed', 'node.failed')
        and event_node is not distinct from run.waiting_node_id
    then
        if run.approval_decision = 'approved' then
            if event_type <> 'node.completed'
                or payload - 'output' <> '{}'::jsonb
            then
                raise exception 'An approved approval completes with its output.'
                    using errcode = '22023';
            end if;
        elsif event_type <> 'node.failed'
            or payload -> 'error' ->> 'code' <> 'APPROVAL_REJECTED'
        then
            raise exception 'A rejected approval fails as APPROVAL_REJECTED.'
                using errcode = '22023';
        end if;
        waiting_after := null;
        decision_after := null;

    elsif event_type = 'run.succeeded' then
        new_status := 'succeeded';

    elsif event_type = 'run.failed' then
        -- The engine reports a cancellation as a failure with RUN_CANCELLED. It
        -- is one only if the user asked for it. RUN_TIMEOUT is always a failure.
        new_status := case
            when payload -> 'error' ->> 'code' = 'RUN_CANCELLED'
                and run.cancel_requested_at is not null
                then 'cancelled'
            else 'failed'
        end;
    end if;

    select * into stored from public.workflow_run_store_event(run, p_event);

    recorded_at := pg_catalog.clock_timestamp();
    update public.workflow_runs as runs
    set last_seq = stored.stored_seq,
        event_bytes = stored.stored_bytes,
        heartbeat_at = recorded_at,
        status = new_status,
        completed_at = case
            when new_status in ('succeeded', 'failed', 'cancelled')
                then recorded_at
        end,
        -- Null unless the event is the terminal one that carries them.
        outputs = case
            when event_type = 'run.succeeded' then payload -> 'outputs'
        end,
        error_code = case
            when event_type = 'run.failed' then payload -> 'error' ->> 'code'
        end,
        error_message = case
            when event_type = 'run.failed' then payload -> 'error' ->> 'message'
        end,
        -- Only a run that is still running keeps its lease, and every event
        -- renews it.
        lease_token = case when new_status = 'running' then runs.lease_token end,
        lease_expires_at = case
            when new_status = 'running' then recorded_at + lease_ttl
        end,
        lease_claim_key = case
            when new_status = 'running' then runs.lease_claim_key
        end,
        pause_reason = case
            when new_status in ('running', 'paused') then pause_reason_after
        end,
        paused_at = case when new_status = 'paused' then recorded_at end,
        pause_requested_at = case
            when new_status = 'running' then runs.pause_requested_at
        end,
        resume_reason = case
            when new_status = 'running' then resume_reason_after
        end,
        waiting_node_id = case
            when new_status in ('running', 'paused') then waiting_after
        end,
        approval_decision = case
            when new_status in ('running', 'paused') then decision_after
        end,
        pause_count = runs.pause_count + pause_increment,
        wait_count = runs.wait_count + wait_increment
    where runs.id = p_run_id;

    return new_status;
end;
$$;

revoke all on function public.append_workflow_run_event(uuid, jsonb, uuid)
    from public, anon, authenticated, service_role;
grant execute on function public.append_workflow_run_event(uuid, jsonb, uuid)
    to authenticated;

-- Takes the right to execute a run, and returns what the caller has to do.
--
-- outcome
--   claimed            the caller holds the lease (token, expires_at) and
--                      must act on mode:
--                        start        nothing was stored: run the workflow;
--                        paused       resume it: the run was paused, or was
--                                     claimed from a pause and lost before it
--                                     recorded run.resumed. The first event
--                                     must be run.resumed (reason paused);
--                        interrupted  recover it. One of 3 recoveries is
--                                     used. The first event must be run.resumed
--                                     (reason interrupted).
--   approval_pending   nothing can run: an approval has no decision. If it was
--                      waiting without the pause being recorded, the pause
--                      (run.paused, approval) is recorded here and now, which
--                      is why this is a result and not an error: an error
--                      would roll the repair back.
--   cancelled          the user had asked for the run to stop while nobody was
--                      executing it, so it is now cancelled, and not claimed.
--
-- Errors, with nothing changed: the run has ended (55000), another executor
-- holds a live lease (55006), no recoveries are left (54430).
--
-- The row lock serialises claims. With a p_claim_key a claim that is repeated
-- while its lease is live returns the same token and expiry, so that a lost
-- answer does not leave the run unclaimable until the lease expires. Without
-- one, a repeated claim is refused like any other.
create function public.claim_workflow_run_execution(
    p_run_id uuid,
    p_claim_key uuid default null
)
returns table (
    outcome text,
    mode text,
    token uuid,
    last_event_seq integer,
    expires_at timestamptz,
    run_status text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
    caller uuid := auth.uid();
    run public.workflow_runs;
    stored record;
    claim_mode text;
    claimed_at timestamptz;
    lease_live boolean;
    new_token uuid;
    pause_event jsonb;
    lease_ttl constant interval := interval '6 minutes';
    max_recoveries constant integer := 3;
begin
    if caller is null then
        raise exception 'Authentication is required.' using errcode = '28000';
    end if;

    select * into run
    from public.workflow_runs as runs
    where runs.id = p_run_id
        and runs.user_id = caller
    for update;
    if not found then
        raise exception 'The run was not found.' using errcode = 'P0002';
    end if;
    if run.status not in ('running', 'paused') then
        raise exception 'The run has already ended.' using errcode = '55000';
    end if;

    claimed_at := pg_catalog.clock_timestamp();
    lease_live := run.lease_token is not null
        and run.lease_expires_at > claimed_at;

    if lease_live
        and p_claim_key is not null
        and run.lease_claim_key = p_claim_key
    then
        return query select
            'claimed'::text,
            case
                when run.resume_reason is not null then run.resume_reason
                when run.last_seq = 0 then 'start'
                else 'interrupted'
            end,
            run.lease_token, run.last_seq, run.lease_expires_at,
            run.status;
        return;
    end if;
    if lease_live then
        raise exception 'The run is being executed.' using errcode = '55006';
    end if;

    -- Nobody is executing the run, so nobody is left to stop it.
    if run.cancel_requested_at is not null then
        perform public.workflow_run_cancel_now(p_run_id);
        return query select
            'cancelled'::text, null::text, null::uuid, run.last_seq,
            null::timestamptz, 'cancelled'::text;
        return;
    end if;

    if run.waiting_node_id is not null and run.approval_decision is null then
        -- The approval started waiting and the run may not have been paused:
        -- record the pause that the engine did not get to write.
        if run.status = 'running' then
            pause_event := pg_catalog.jsonb_build_object(
                'runId', run.id::text,
                'seq', run.last_seq + 1,
                'timestamp', public.workflow_run_timestamp(),
                'type', 'run.paused',
                'payload', pg_catalog.jsonb_build_object('reason', 'approval')
            );
            if not public.workflow_run_event_is_valid(pause_event) then
                raise exception 'The pause event is malformed.'
                    using errcode = '23514';
            end if;
            select * into stored
            from public.workflow_run_store_event(run, pause_event);

            update public.workflow_runs as runs
            set status = 'paused',
                pause_reason = 'approval',
                paused_at = claimed_at,
                last_seq = stored.stored_seq,
                event_bytes = stored.stored_bytes,
                heartbeat_at = claimed_at,
                lease_token = null,
                lease_expires_at = null,
                lease_claim_key = null,
                resume_reason = null,
                pause_requested_at = null
            where runs.id = p_run_id;
            run.last_seq := stored.stored_seq;
        end if;
        return query select
            'approval_pending'::text, null::text, null::uuid, run.last_seq,
            null::timestamptz, 'paused'::text;
        return;
    end if;

    claim_mode := case
        when run.status = 'paused' then 'paused'
        when run.last_seq = 0 then 'start'
        -- Claimed from a pause before, and lost before run.resumed.
        when run.pause_reason is not null then 'paused'
        else 'interrupted'
    end;
    if claim_mode = 'interrupted' and run.recovery_count >= max_recoveries then
        raise exception 'The run has used all its recoveries.'
            using errcode = '54430';
    end if;

    new_token := gen_random_uuid();
    update public.workflow_runs as runs
    set status = 'running',
        lease_token = new_token,
        lease_expires_at = claimed_at + lease_ttl,
        lease_claim_key = p_claim_key,
        resume_reason = case when claim_mode = 'start' then null else claim_mode end,
        recovery_count = runs.recovery_count
            + case when claim_mode = 'interrupted' then 1 else 0 end,
        paused_at = null,
        heartbeat_at = claimed_at
    where runs.id = p_run_id;

    return query select
        'claimed'::text, claim_mode, new_token, run.last_seq,
        claimed_at + lease_ttl, 'running'::text;
end;
$$;

revoke all on function public.claim_workflow_run_execution(uuid, uuid)
    from public, anon, authenticated, service_role;
grant execute on function public.claim_workflow_run_execution(uuid, uuid)
    to authenticated;

-- Extends the lease of the executor that holds it, and returns when it now
-- expires. Appending an event does the same, so this is for a run that stays
-- silent for a long time. A token that is not the current one, or whose lease
-- has expired, is refused (55L01), which tells a stale executor to stop.
create function public.renew_workflow_run_lease(
    p_run_id uuid,
    p_lease_token uuid
)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
    caller uuid := auth.uid();
    run public.workflow_runs;
    renewed_at timestamptz;
    lease_ttl constant interval := interval '6 minutes';
begin
    if caller is null then
        raise exception 'Authentication is required.' using errcode = '28000';
    end if;

    select * into run
    from public.workflow_runs as runs
    where runs.id = p_run_id
        and runs.user_id = caller
    for update;
    if not found then
        raise exception 'The run was not found.' using errcode = 'P0002';
    end if;
    if run.status not in ('running', 'paused') then
        raise exception 'The run has already ended.' using errcode = '55000';
    end if;
    if run.lease_token is null
        or p_lease_token is distinct from run.lease_token
        or run.lease_expires_at <= pg_catalog.clock_timestamp()
    then
        raise exception 'The run is no longer held by this executor.'
            using errcode = '55L01';
    end if;

    renewed_at := pg_catalog.clock_timestamp();
    update public.workflow_runs as runs
    set lease_expires_at = renewed_at + lease_ttl,
        heartbeat_at = renewed_at
    where runs.id = p_run_id;
    return renewed_at + lease_ttl;
end;
$$;

revoke all on function public.renew_workflow_run_lease(uuid, uuid)
    from public, anon, authenticated, service_role;
grant execute on function public.renew_workflow_run_lease(uuid, uuid)
    to authenticated;

-- Records that the user wants a running run to pause, and returns its status.
-- The engine pauses at the next node boundary, when it sees the request, and
-- never in the middle of a node. A run that is paused or has ended is left as
-- it is, a repeated request keeps the time of the first, and a cancellation
-- that has been requested wins. Refused (54430) when the run has used all its
-- pauses, so that the pause the engine then writes is always within budget, and
-- (54000) when the run has no room left for the pause and the resume, which
-- the events in between then keep free (pause_owed in workflow_run_store_event).
create function public.request_workflow_run_pause(p_run_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    caller uuid := auth.uid();
    run public.workflow_runs;
    max_pauses constant integer := 10;
    -- As in workflow_run_store_event.
    max_bytes constant integer := 25165824;
    terminal_reserve constant integer := 19186539;
    paused_max constant integer := 159;
    resumed_max constant integer := 163;
    max_recoveries constant integer := 3;
begin
    if caller is null then
        raise exception 'Authentication is required.' using errcode = '28000';
    end if;

    select * into run
    from public.workflow_runs as runs
    where runs.id = p_run_id
        and runs.user_id = caller
    for update;
    if not found then
        raise exception 'The run was not found.' using errcode = 'P0002';
    end if;

    if run.status = 'running'
        and run.cancel_requested_at is null
        and run.pause_requested_at is null
    then
        if run.pause_count >= max_pauses then
            raise exception 'The run has used all its pauses.'
                using errcode = '54430';
        end if;
        -- The room that run.paused and run.resumed will need, as
        -- workflow_run_store_event leaves it for them. Refused here, before
        -- the flag is set, because the engine could not write the pause.
        if run.event_bytes::bigint + paused_max + resumed_max
            + terminal_reserve
            + (max_recoveries - run.recovery_count)::bigint * resumed_max
            > max_bytes
        then
            raise exception 'The run has too much event data.'
                using errcode = '54000';
        end if;
        update public.workflow_runs as runs
        set pause_requested_at = pg_catalog.clock_timestamp()
        where runs.id = p_run_id;
    end if;

    return run.status;
end;
$$;

revoke all on function public.request_workflow_run_pause(uuid)
    from public, anon, authenticated, service_role;
grant execute on function public.request_workflow_run_pause(uuid)
    to authenticated;

-- Records the decision on the approval that a paused run is waiting at, and
-- returns it. The caller names the node it is deciding and nothing else: the
-- event is written here, from the run's own state, with the database's clock.
-- The run stays paused; continuing it is a claim.
--
-- Idempotent: the same decision again returns it, whatever state the run is in
-- now, and a different one is refused (55L03). Anything else that is not a
-- paused run waiting at that node with no decision is refused (55L02).
create function public.decide_workflow_run_approval(
    p_run_id uuid,
    p_node_id text,
    p_decision text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    caller uuid := auth.uid();
    run public.workflow_runs;
    earlier text;
    decision_event jsonb;
    stored record;
    decided_at timestamptz;
begin
    if caller is null then
        raise exception 'Authentication is required.' using errcode = '28000';
    end if;
    if p_decision is null or p_decision not in ('approved', 'rejected')
        or p_node_id is null or p_node_id = ''
    then
        raise exception 'The decision is malformed.' using errcode = '23514';
    end if;

    select * into run
    from public.workflow_runs as runs
    where runs.id = p_run_id
        and runs.user_id = caller
    for update;
    if not found then
        raise exception 'The run was not found.' using errcode = 'P0002';
    end if;

    select events.payload ->> 'decision' into earlier
    from public.workflow_run_events as events
    where events.run_id = p_run_id
        and events.type = 'approval.decided'
        and events.node_id = p_node_id;
    if found then
        if earlier = p_decision then
            return earlier;
        end if;
        raise exception 'The approval has already been decided differently.'
            using errcode = '55L03';
    end if;

    if run.status <> 'paused'
        or run.pause_reason is distinct from 'approval'
        or run.waiting_node_id is distinct from p_node_id
        or run.approval_decision is not null
    then
        raise exception 'No approval is waiting here.' using errcode = '55L02';
    end if;

    decision_event := pg_catalog.jsonb_build_object(
        'runId', run.id::text,
        'seq', run.last_seq + 1,
        'timestamp', public.workflow_run_timestamp(),
        'type', 'approval.decided',
        'nodeId', p_node_id,
        'payload', pg_catalog.jsonb_build_object('decision', p_decision)
    );
    if not public.workflow_run_event_is_valid(decision_event) then
        raise exception 'The decision event is malformed.'
            using errcode = '23514';
    end if;
    select * into stored
    from public.workflow_run_store_event(run, decision_event);

    decided_at := pg_catalog.clock_timestamp();
    update public.workflow_runs as runs
    set approval_decision = p_decision,
        last_seq = stored.stored_seq,
        event_bytes = stored.stored_bytes,
        heartbeat_at = decided_at
    where runs.id = p_run_id;
    return p_decision;
end;
$$;

revoke all on function public.decide_workflow_run_approval(uuid, text, text)
    from public, anon, authenticated, service_role;
grant execute on function public.decide_workflow_run_approval(uuid, text, text)
    to authenticated;

-- Records that the user wants the run to stop, and returns its status.
--   paused, or running with no live lease (nobody is executing it, so nobody
--   would ever see a flag): cancelled at once, with no event, and 'cancelled'
--   is returned. A paused run cannot record one: the engine has no event for
--   it, and replay refuses run.failed while a run is paused.
--   running with a live lease: as before, the request is recorded and the run
--   is still running afterwards. It ends when the engine reports how it ended,
--   which may be a success if it finished first.
--   ended: left as it is.
create or replace function public.request_workflow_run_cancel(p_run_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    caller uuid := auth.uid();
    run public.workflow_runs;
begin
    if caller is null then
        raise exception 'Authentication is required.' using errcode = '28000';
    end if;

    select * into run
    from public.workflow_runs as runs
    where runs.id = p_run_id
        and runs.user_id = caller
    for update;
    if not found then
        raise exception 'The run was not found.' using errcode = 'P0002';
    end if;

    if run.status = 'paused'
        or (
            run.status = 'running'
            and (
                run.lease_token is null
                or run.lease_expires_at <= pg_catalog.clock_timestamp()
            )
        )
    then
        perform public.workflow_run_cancel_now(p_run_id);
        return 'cancelled';
    end if;

    if run.status = 'running' then
        -- Repeated requests keep the time of the first.
        update public.workflow_runs as runs
        set cancel_requested_at = pg_catalog.clock_timestamp()
        where runs.id = p_run_id
            and runs.cancel_requested_at is null;
    end if;

    return run.status;
end;
$$;

revoke all on function public.request_workflow_run_cancel(uuid)
    from public, anon, authenticated, service_role;
grant execute on function public.request_workflow_run_cancel(uuid)
    to authenticated;

-- Fails a run whose process died, as before: a run that has recorded an event
-- in the last 15 minutes is left alone, and so is one whose lease is live.
-- What is new is that the lease, pause and approval state are cleared, which
-- the terminal state requires. A paused run is never failed by this: pausing
-- is not silence, and cancelling ends one.
create or replace function public.mark_workflow_run_interrupted(p_run_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    caller uuid := auth.uid();
    run public.workflow_runs;
    marked_at timestamptz;
begin
    if caller is null then
        raise exception 'Authentication is required.' using errcode = '28000';
    end if;

    select * into run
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
        or (run.lease_expires_at is not null and run.lease_expires_at > marked_at)
    then
        return run.status;
    end if;

    update public.workflow_runs as runs
    set status = 'failed',
        error_code = 'RUN_INTERRUPTED',
        error_message = 'The run stopped unexpectedly.',
        completed_at = marked_at,
        lease_token = null,
        lease_expires_at = null,
        lease_claim_key = null,
        pause_reason = null,
        waiting_node_id = null,
        approval_decision = null,
        pause_requested_at = null,
        resume_reason = null,
        paused_at = null
    where runs.id = p_run_id;

    return 'failed';
end;
$$;

revoke all on function public.mark_workflow_run_interrupted(uuid)
    from public, anon, authenticated, service_role;
grant execute on function public.mark_workflow_run_interrupted(uuid)
    to authenticated;

-- A workflow cannot be deleted while it has a run that has not ended: such a
-- run could no longer be reached from its workflow, and the database would
-- keep it holding a slot. Ended runs keep their snapshot, as before, and are
-- not in the way.
--
-- Deleting a user removes their workflows and runs together, by foreign key
-- cascade, and must not be blocked by the runs that go with it. A cascade runs
-- the delete from inside another trigger, so the guard applies only to a
-- delete that is not nested in one (pg_trigger_depth() = 1 is this trigger
-- alone). It does not look at auth.users, which the function's owner may not
-- be allowed to read.
create function public.prevent_workflow_delete_with_active_runs()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    if pg_catalog.pg_trigger_depth() = 1
        and exists (
            select 1
            from public.workflow_runs as runs
            where runs.workflow_id = old.id
                and runs.status in ('running', 'paused')
        )
    then
        raise exception 'The workflow has runs that have not ended.'
            using errcode = '23503';
    end if;
    return old;
end;
$$;

revoke all on function public.prevent_workflow_delete_with_active_runs()
    from public, anon, authenticated, service_role;

create trigger workflows_prevent_delete_with_active_runs
    before delete on public.workflows
    for each row
    execute function public.prevent_workflow_delete_with_active_runs();
