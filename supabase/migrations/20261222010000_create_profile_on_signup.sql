create function public.handle_new_auth_user_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    insert into public.profiles (id, display_name)
    values (
        new.id,
        nullif(pg_catalog.btrim(new.raw_user_meta_data ->> 'display_name'), '')
    )
    on conflict (id) do nothing;

    return new;
end;
$$;

revoke all on function public.handle_new_auth_user_profile()
    from public, anon, authenticated;

create trigger on_auth_user_created_profile
    after insert on auth.users
    for each row execute function public.handle_new_auth_user_profile();
