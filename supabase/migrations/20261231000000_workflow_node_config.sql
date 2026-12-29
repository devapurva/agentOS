-- Day 19: optional node configuration in workflow definitions.
--
-- Replaces the validator used by workflows_definition_check. Only the rules for
-- node data differ from 20261230000000_workflows.sql. Everything accepted
-- before is still accepted, so existing rows need no backfill.

create or replace function public.workflow_definition_is_valid(value jsonb)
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
    node_config jsonb;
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
            or (node -> 'data') - array['label', 'config'] <> '{}'::jsonb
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
        -- Optional, and each field is optional too, so that drafts can be
        -- saved. A supplied field must still be valid. Every comparison below
        -- is guarded by ?, so a missing key never yields NULL.
        if (node -> 'data') ? 'config' then
            node_config := node -> 'data' -> 'config';
            if pg_catalog.jsonb_typeof(node_config) <> 'object' then
                return false;
            end if;
            if node ->> 'type' = 'agent' then
                if node_config - array['agentId'] <> '{}'::jsonb then
                    return false;
                end if;
                if node_config ? 'agentId' then
                    if pg_catalog.jsonb_typeof(node_config -> 'agentId') <> 'string'
                        or node_config ->> 'agentId' !~*
                            '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                    then
                        return false;
                    end if;
                end if;
            elsif node ->> 'type' = 'tool' then
                if node_config - array['toolId'] <> '{}'::jsonb then
                    return false;
                end if;
                if node_config ? 'toolId' then
                    if pg_catalog.jsonb_typeof(node_config -> 'toolId') <> 'string'
                        or node_config ->> 'toolId' not in (
                            'uppercase', 'word_count', 'sort_lines'
                        )
                    then
                        return false;
                    end if;
                end if;
            elsif node ->> 'type' = 'condition' then
                if node_config - array['operator', 'value'] <> '{}'::jsonb then
                    return false;
                end if;
                if node_config ? 'operator' then
                    if pg_catalog.jsonb_typeof(node_config -> 'operator') <> 'string'
                        or node_config ->> 'operator' not in (
                            'contains', 'equals', 'not_equals'
                        )
                    then
                        return false;
                    end if;
                end if;
                if node_config ? 'value' then
                    if pg_catalog.jsonb_typeof(node_config -> 'value') <> 'string'
                        or pg_catalog.length(node_config ->> 'value') > 1000
                    then
                        return false;
                    end if;
                end if;
            else
                return false;
            end if;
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

-- Replacing a function keeps its privileges. They are restated so that this
-- migration does not depend on that.
revoke all on function public.workflow_definition_is_valid(jsonb)
    from public, anon, authenticated, service_role;
grant execute on function public.workflow_definition_is_valid(jsonb)
    to authenticated;
