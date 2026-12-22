create table public.profiles (
    id uuid primary key references auth.users (id) on delete cascade,
    display_name text,
    avatar_url text,
    created_at timestamptz not null default pg_catalog.now(),
    updated_at timestamptz not null default pg_catalog.now()
);

create table public.agents (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users (id) on delete cascade,
    name text not null check (pg_catalog.length(pg_catalog.btrim(name)) > 0),
    description text not null default '',
    icon_id text not null check (
        icon_id in (
            'bot',
            'code',
            'file-text',
            'headphones',
            'mail',
            'search',
            'sparkles',
            'users'
        )
    ),
    status text not null default 'Inactive'
        check (status in ('Active', 'Inactive')),
    provider text not null check (pg_catalog.length(pg_catalog.btrim(provider)) > 0),
    model text not null check (pg_catalog.length(pg_catalog.btrim(model)) > 0),
    configuration jsonb,
    created_at timestamptz not null default pg_catalog.now(),
    updated_at timestamptz not null default pg_catalog.now(),
    constraint agents_id_user_id_key unique (id, user_id),
    constraint agents_configuration_check check (
        configuration is null
        or (
            pg_catalog.jsonb_typeof(configuration) = 'object'
            and configuration ?& array[
                'category',
                'systemInstructions',
                'temperature',
                'maxOutputTokens',
                'responseStyle',
                'structuredResponses',
                'webResearch',
                'conversationContext'
            ]
            and configuration - array[
                'category',
                'systemInstructions',
                'temperature',
                'maxOutputTokens',
                'responseStyle',
                'structuredResponses',
                'webResearch',
                'conversationContext'
            ] = '{}'::jsonb
            and pg_catalog.jsonb_typeof(configuration -> 'category') = 'string'
            and configuration ->> 'category' in (
                'Research',
                'Writing',
                'Support',
                'Development',
                'Analysis'
            )
            and pg_catalog.jsonb_typeof(configuration -> 'systemInstructions') = 'string'
            and case
                when pg_catalog.jsonb_typeof(configuration -> 'temperature') = 'number'
                    then (configuration ->> 'temperature')::numeric between 0 and 1
                else false
            end
            and case
                when pg_catalog.jsonb_typeof(configuration -> 'maxOutputTokens') = 'number'
                    then (configuration ->> 'maxOutputTokens')::numeric between 1 and 32768
                        and pg_catalog.trunc((configuration ->> 'maxOutputTokens')::numeric)
                            = (configuration ->> 'maxOutputTokens')::numeric
                else false
            end
            and pg_catalog.jsonb_typeof(configuration -> 'responseStyle') = 'string'
            and configuration ->> 'responseStyle' in (
                'Concise',
                'Balanced',
                'Detailed'
            )
            and pg_catalog.jsonb_typeof(configuration -> 'structuredResponses') = 'boolean'
            and pg_catalog.jsonb_typeof(configuration -> 'webResearch') = 'boolean'
            and pg_catalog.jsonb_typeof(configuration -> 'conversationContext') = 'boolean'
        )
    )
);

create table public.executions (
    id uuid primary key default gen_random_uuid(),
    agent_id uuid not null,
    user_id uuid not null references auth.users (id) on delete cascade,
    task_description text not null check (
        pg_catalog.length(pg_catalog.btrim(task_description)) > 0
    ),
    input text not null,
    output text,
    error_message text,
    status text not null default 'pending'
        check (status in ('pending', 'running', 'succeeded', 'failed', 'cancelled')),
    started_at timestamptz,
    completed_at timestamptz,
    duration_ms bigint check (duration_ms is null or duration_ms >= 0),
    input_tokens integer check (input_tokens is null or input_tokens >= 0),
    output_tokens integer check (output_tokens is null or output_tokens >= 0),
    total_tokens integer check (total_tokens is null or total_tokens >= 0),
    created_at timestamptz not null default pg_catalog.now(),
    constraint executions_agent_user_fkey
        foreign key (agent_id, user_id)
        references public.agents (id, user_id)
        on delete cascade,
    constraint executions_timestamps_check
        check (
            started_at is null
            or completed_at is null
            or completed_at >= started_at
        )
);

create index agents_user_id_created_at_idx
    on public.agents (user_id, created_at desc);
create index executions_user_id_created_at_idx
    on public.executions (user_id, created_at desc);
create index executions_agent_id_created_at_idx
    on public.executions (agent_id, created_at desc);

create function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
    new.updated_at = pg_catalog.now();
    return new;
end;
$$;

create trigger profiles_set_updated_at
    before update on public.profiles
    for each row execute function public.set_updated_at();

create trigger agents_set_updated_at
    before update on public.agents
    for each row execute function public.set_updated_at();

alter table public.profiles enable row level security;
alter table public.agents enable row level security;
alter table public.executions enable row level security;

grant select, update on public.profiles to authenticated;
grant select, insert, update, delete on public.agents to authenticated;
grant select, insert, update, delete on public.executions to authenticated;

create policy "Profiles are readable by their owner"
    on public.profiles for select to authenticated
    using ((select auth.uid()) = id);

create policy "Profiles are updatable by their owner"
    on public.profiles for update to authenticated
    using ((select auth.uid()) = id)
    with check ((select auth.uid()) = id);

create policy "Agents are readable by their owner"
    on public.agents for select to authenticated
    using ((select auth.uid()) = user_id);

create policy "Users can create their own agents"
    on public.agents for insert to authenticated
    with check ((select auth.uid()) = user_id);

create policy "Users can update their own agents"
    on public.agents for update to authenticated
    using ((select auth.uid()) = user_id)
    with check ((select auth.uid()) = user_id);

create policy "Users can delete their own agents"
    on public.agents for delete to authenticated
    using ((select auth.uid()) = user_id);

create policy "Executions are readable by their agent owner"
    on public.executions for select to authenticated
    using (
        user_id = (select auth.uid())
        and exists (
            select 1
            from public.agents
            where agents.id = executions.agent_id
                and agents.user_id = (select auth.uid())
        )
    );

create policy "Users can create executions for their own agents"
    on public.executions for insert to authenticated
    with check (
        user_id = (select auth.uid())
        and exists (
            select 1
            from public.agents
            where agents.id = executions.agent_id
                and agents.user_id = (select auth.uid())
        )
    );

create policy "Users can update executions for their own agents"
    on public.executions for update to authenticated
    using (
        user_id = (select auth.uid())
        and exists (
            select 1
            from public.agents
            where agents.id = executions.agent_id
                and agents.user_id = (select auth.uid())
        )
    )
    with check (
        user_id = (select auth.uid())
        and exists (
            select 1
            from public.agents
            where agents.id = executions.agent_id
                and agents.user_id = (select auth.uid())
        )
    );

create policy "Users can delete executions for their own agents"
    on public.executions for delete to authenticated
    using (
        user_id = (select auth.uid())
        and exists (
            select 1
            from public.agents
            where agents.id = executions.agent_id
                and agents.user_id = (select auth.uid())
        )
    );
