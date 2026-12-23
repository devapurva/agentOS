grant insert on table public.profiles to authenticated;

drop policy if exists "Profiles can be inserted by their owner"
    on public.profiles;

create policy "Profiles can be inserted by their owner"
    on public.profiles for insert to authenticated
    with check ((select auth.uid()) = id);
