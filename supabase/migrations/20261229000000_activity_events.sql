-- Day 15: agent lifecycle activity log and notification read state.
--
-- Execution activity is derived from public.executions and is NOT stored here.
-- This table only records agent created/updated events, which cannot be
-- reconstructed from public.agents.

-- Notification read state: events completed after this instant are unread.
-- Null means the user has never marked notifications as seen. The existing
-- owner select/update policies and grants on public.profiles already cover
-- this column, so no policy changes are needed.
alter table public.profiles
    add column notifications_seen_at timestamptz;

create table public.activity_events (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users (id) on delete cascade,
    event_type text not null check (
        event_type in ('agent.created', 'agent.updated')
    ),
    -- Intentionally NOT a foreign key to public.agents: deleting an agent
    -- must not delete or null out its history. agent_name is a snapshot so
    -- events stay readable after the agent is gone.
    agent_id uuid not null,
    agent_name text not null check (
        pg_catalog.length(pg_catalog.btrim(agent_name)) > 0
    ),
    created_at timestamptz not null default pg_catalog.now()
);

create index activity_events_user_id_created_at_idx
    on public.activity_events (user_id, created_at desc, id desc);

alter table public.activity_events enable row level security;

-- Read-only for clients: rows are written only by the security definer
-- trigger below, so there is no insert, update or delete grant or policy.
grant select on public.activity_events to authenticated;

create policy "Activity events are readable by their owner"
    on public.activity_events for select to authenticated
    using ((select auth.uid()) = user_id);

-- Recorded in the same transaction as the agent write, so a successful
-- mutation can never lose its event and a failed or rolled-back mutation never
-- leaves one behind.
--
-- SECURITY DEFINER: the function runs as its owner (the migration role, which
-- also owns activity_events and therefore bypasses its RLS), so clients need
-- no insert privilege and cannot fabricate events. It only ever writes the
-- row's own NEW.user_id and NEW.name, search_path is pinned to empty, every
-- object is schema-qualified, and execute is revoked from all client roles
-- (triggers do not need caller execute privilege). No service role is used.
create function public.record_agent_activity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    if tg_op = 'INSERT' then
        insert into public.activity_events (user_id, event_type, agent_id, agent_name)
        values (new.user_id, 'agent.created', new.id, new.name);
    elsif tg_op = 'UPDATE' then
        -- Skip no-op saves; updated_at is bumped by a separate trigger and is
        -- deliberately not part of this comparison.
        if (
            old.name, old.description, old.icon_id, old.status,
            old.provider, old.model, old.configuration
        ) is not distinct from (
            new.name, new.description, new.icon_id, new.status,
            new.provider, new.model, new.configuration
        ) then
            return new;
        end if;

        insert into public.activity_events (user_id, event_type, agent_id, agent_name)
        values (new.user_id, 'agent.updated', new.id, new.name);
    end if;

    return new;
end;
$$;

revoke all on function public.record_agent_activity()
    from public, anon, authenticated;

create trigger agents_record_activity
    after insert or update on public.agents
    for each row execute function public.record_agent_activity();
