-- Day 16: visual workflow definitions.
--
-- Stores the graph a user draws in the workflow builder. Nothing here runs a
-- workflow, and no existing table is changed.

-- Keep the database boundary consistent with the server-side workflow schema.
-- The graph may be incomplete, but every persisted element must be structurally
-- valid. A function is used because PostgreSQL CHECK constraints cannot contain
-- subqueries, while array elements and graph relationships need to be inspected.
create function public.workflow_definition_is_valid(value jsonb)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
    node jsonb;
    edge jsonb;
    target_type text;
    node_id text;
    edge_id text;
    source_id text;
    target_id text;
    source_type text;
    source_handle text;
    node_ids text[] := '{}'::text[];
    edge_ids text[] := '{}'::text[];
    connection_keys jsonb[] := '{}'::jsonb[];
    connection_key jsonb;
    -- Exactly the characters String.prototype.trim() removes. btrim() strips
    -- only U+0020 by default, so a label such as U+2003 would be stored here
    -- and then rejected by the server-side schema on load.
    js_whitespace constant text :=
        E'\u0009\u000A\u000B\u000C\u000D\u0020\u00A0\u1680'
        '\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A'
        '\u2028\u2029\u202F\u205F\u3000\uFEFF';
begin
    -- Comparisons with NULL are not true, so without this guard SQL NULL would
    -- fall through every check below and be reported as valid.
    if value is null then
        return false;
    end if;
    if pg_catalog.jsonb_typeof(value) <> 'object' then
        return false;
    end if;
    if not (value ?& array['schemaVersion', 'nodes', 'edges'])
        or value - array['schemaVersion', 'nodes', 'edges'] <> '{}'::jsonb
        or value -> 'schemaVersion' <> '1'::jsonb
    then
        return false;
    end if;
    if pg_catalog.jsonb_typeof(value -> 'nodes') <> 'array'
        or pg_catalog.jsonb_typeof(value -> 'edges') <> 'array'
    then
        return false;
    end if;
    if pg_catalog.jsonb_array_length(value -> 'nodes') > 200
        or pg_catalog.jsonb_array_length(value -> 'edges') > 500
    then
        return false;
    end if;

    for node in
        select entries.item
        from pg_catalog.jsonb_array_elements(value -> 'nodes') as entries(item)
    loop
        if pg_catalog.jsonb_typeof(node) <> 'object' then
            return false;
        end if;
        if not (node ?& array['id', 'type', 'position', 'data'])
            or node - array['id', 'type', 'position', 'data'] <> '{}'::jsonb
        then
            return false;
        end if;
        if pg_catalog.jsonb_typeof(node -> 'id') <> 'string'
            or pg_catalog.length(node ->> 'id') not between 1 and 64
            or pg_catalog.jsonb_typeof(node -> 'type') <> 'string'
            or node ->> 'type' not in (
                'input', 'agent', 'condition', 'approval', 'tool', 'output'
            )
        then
            return false;
        end if;
        if pg_catalog.jsonb_typeof(node -> 'position') <> 'object' then
            return false;
        end if;
        if not ((node -> 'position') ?& array['x', 'y'])
            or (node -> 'position') - array['x', 'y'] <> '{}'::jsonb
        then
            return false;
        end if;
        if pg_catalog.jsonb_typeof(node -> 'position' -> 'x') <> 'number'
            or pg_catalog.jsonb_typeof(node -> 'position' -> 'y') <> 'number'
        then
            return false;
        end if;
        if (node -> 'position' ->> 'x')::numeric not between -1000000 and 1000000
            or (node -> 'position' ->> 'y')::numeric not between -1000000 and 1000000
        then
            return false;
        end if;
        if pg_catalog.jsonb_typeof(node -> 'data') <> 'object' then
            return false;
        end if;
        if not ((node -> 'data') ?& array['label'])
            or (node -> 'data') - array['label'] <> '{}'::jsonb
            or pg_catalog.jsonb_typeof(node -> 'data' -> 'label') <> 'string'
        then
            return false;
        end if;
        -- length() counts Unicode code points, as Zod's min() and max() do.
        if pg_catalog.length(
            pg_catalog.btrim(node -> 'data' ->> 'label', js_whitespace)
        ) not between 1 and 80
        then
            return false;
        end if;

        node_id := node ->> 'id';
        if node_id = any(node_ids) then
            return false;
        end if;
        node_ids := array_append(node_ids, node_id);
    end loop;

    for edge in
        select entries.item
        from pg_catalog.jsonb_array_elements(value -> 'edges') as entries(item)
    loop
        if pg_catalog.jsonb_typeof(edge) <> 'object' then
            return false;
        end if;
        if not (edge ?& array['id', 'source', 'target'])
            or edge - array['id', 'source', 'target', 'sourceHandle']
                <> '{}'::jsonb
        then
            return false;
        end if;
        if pg_catalog.jsonb_typeof(edge -> 'id') <> 'string'
            or pg_catalog.length(edge ->> 'id') not between 1 and 64
            or pg_catalog.jsonb_typeof(edge -> 'source') <> 'string'
            or pg_catalog.length(edge ->> 'source') not between 1 and 64
            or pg_catalog.jsonb_typeof(edge -> 'target') <> 'string'
            or pg_catalog.length(edge ->> 'target') not between 1 and 64
        then
            return false;
        end if;
        if edge ? 'sourceHandle' then
            if pg_catalog.jsonb_typeof(edge -> 'sourceHandle') <> 'string'
                or edge ->> 'sourceHandle' not in ('true', 'false')
            then
                return false;
            end if;
        end if;

        edge_id := edge ->> 'id';
        source_id := edge ->> 'source';
        target_id := edge ->> 'target';
        if edge_id = any(edge_ids) then
            return false;
        end if;
        edge_ids := array_append(edge_ids, edge_id);

        if source_id = target_id
            or not (source_id = any(node_ids))
            or not (target_id = any(node_ids))
        then
            return false;
        end if;

        select entries.item ->> 'type'
        into source_type
        from pg_catalog.jsonb_array_elements(value -> 'nodes') as entries(item)
        where entries.item ->> 'id' = source_id;

        select entries.item ->> 'type'
        into target_type
        from pg_catalog.jsonb_array_elements(value -> 'nodes') as entries(item)
        where entries.item ->> 'id' = target_id;

        if source_type = 'output'
            or target_type = 'input'
            or (source_type = 'condition' and not (edge ? 'sourceHandle'))
            or (source_type <> 'condition' and edge ? 'sourceHandle')
        then
            return false;
        end if;

        source_handle := edge ->> 'sourceHandle';
        connection_key := pg_catalog.jsonb_build_array(
            source_id,
            case when edge ? 'sourceHandle' then source_handle else null end,
            target_id
        );
        if connection_key = any(connection_keys) then
            return false;
        end if;
        connection_keys := array_append(connection_keys, connection_key);
    end loop;

    -- Kahn-equivalent reachability check: a path from a node back to itself is
    -- a cycle. UNION (rather than UNION ALL) bounds the recursive relation.
    if exists (
        with recursive paths(source_id, target_id) as (
            select entries.item ->> 'source', entries.item ->> 'target'
            from pg_catalog.jsonb_array_elements(value -> 'edges') as entries(item)
            union
            select paths.source_id, entries.item ->> 'target'
            from paths
            join pg_catalog.jsonb_array_elements(value -> 'edges') as entries(item)
                on entries.item ->> 'source' = paths.target_id
        )
        -- Qualified because PL/pgSQL variables share these column names.
        select 1 from paths where paths.source_id = paths.target_id
    ) then
        return false;
    end if;

    return true;
end;
$$;

-- The check constraint calls this as the writing user, so authenticated needs
-- EXECUTE. State it here rather than relying on default privileges.
revoke all on function public.workflow_definition_is_valid(jsonb)
    from public, anon, authenticated, service_role;
grant execute on function public.workflow_definition_is_valid(jsonb)
    to authenticated;

create function public.prevent_workflow_identity_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
    if new.id is distinct from old.id or new.user_id is distinct from old.user_id then
        raise exception 'Workflow identity columns are immutable.'
            using errcode = 'check_violation';
    end if;
    return new;
end;
$$;

revoke all on function public.prevent_workflow_identity_change() from public, anon, authenticated;

-- Makes optimistic concurrency hold for every writer, including direct Data API
-- requests: a row starts at revision 1 and each update moves it forward by one.
create function public.enforce_workflow_revision()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
    if tg_op = 'INSERT' then
        if new.revision is distinct from 1 then
            raise exception 'A new workflow must start at revision 1.'
                using errcode = 'check_violation';
        end if;
    elsif new.revision is distinct from old.revision + 1 then
        raise exception 'A workflow update must increment the revision by one.'
            using errcode = 'check_violation';
    end if;
    return new;
end;
$$;

revoke all on function public.enforce_workflow_revision() from public, anon, authenticated;

create table public.workflows (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users (id) on delete cascade,
    -- Trimmed like String.prototype.trim(), so that a direct write cannot
    -- store a visually empty name. Same character list as node labels above.
    name text not null check (
        pg_catalog.length(
            pg_catalog.btrim(
                name,
                E'\u0009\u000A\u000B\u000C\u000D\u0020\u00A0\u1680'
                '\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A'
                '\u2028\u2029\u202F\u205F\u3000\uFEFF'
            )
        ) between 1 and 120
    ),
    description text not null default '' check (
        pg_catalog.length(description) <= 500
    ),
    definition jsonb not null
        default '{"schemaVersion": 1, "nodes": [], "edges": []}'::jsonb,
    -- Optimistic concurrency: every save matches the revision it loaded and
    -- increments it, so a stale tab cannot overwrite newer work. The
    -- workflows_enforce_revision trigger rejects any other change.
    revision integer not null default 1 check (revision >= 1),
    created_at timestamptz not null default pg_catalog.now(),
    updated_at timestamptz not null default pg_catalog.now(),
    -- Lets future tables reference a workflow together with its owner.
    constraint workflows_id_user_id_key unique (id, user_id),
    -- Incomplete drafts remain valid, but every persisted element must satisfy
    -- the same structural and graph invariants as the server-side schema.
    constraint workflows_definition_check check (
        pg_catalog.octet_length(definition::text) <= 1048576
        and public.workflow_definition_is_valid(definition)
    )
);

create index workflows_user_id_updated_at_idx
    on public.workflows (user_id, updated_at desc, id desc);

create trigger workflows_enforce_revision
    before insert or update on public.workflows
    for each row execute function public.enforce_workflow_revision();

create trigger workflows_set_updated_at
    before update on public.workflows
    for each row execute function public.set_updated_at();

create trigger workflows_prevent_identity_change
    before update on public.workflows
    for each row execute function public.prevent_workflow_identity_change();

alter table public.workflows enable row level security;

-- Default privileges differ between projects and between the roles that run
-- migrations, so reset whatever the new table inherited before granting.
revoke all privileges on table public.workflows
    from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.workflows to authenticated;

create policy "Workflows are readable by their owner"
    on public.workflows for select to authenticated
    using ((select auth.uid()) = user_id);

create policy "Users can create their own workflows"
    on public.workflows for insert to authenticated
    with check ((select auth.uid()) = user_id);

create policy "Users can update their own workflows"
    on public.workflows for update to authenticated
    using ((select auth.uid()) = user_id)
    with check ((select auth.uid()) = user_id);

create policy "Users can delete their own workflows"
    on public.workflows for delete to authenticated
    using ((select auth.uid()) = user_id);
