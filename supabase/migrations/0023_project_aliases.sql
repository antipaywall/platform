-- A previous GitHub path points to an identity, never to another alias. Keep a
-- tombstone when a project is deleted so an older mapping cannot take its place.
create table public.project_aliases (
  old_name text primary key check (old_name = lower(old_name)),
  github_id bigint references public.projects (github_id) on delete set null
);
alter table public.project_aliases enable row level security;
revoke all on public.project_aliases from anon, authenticated;
grant select, insert, update on public.project_aliases to service_role;

create function public.remember_project_move() returns trigger
language plpgsql security invoker set search_path = ''
as $$
begin
  -- The sync temporarily appends ~replaced-<id> when another repository
  -- takes a name. Retire any mapping for that path instead of linking it.
  insert into public.project_aliases (old_name, github_id)
  values (lower(old.full_name), case
    when new.github_id = old.github_id and new.full_name ~ '^[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+$'
    then new.github_id end)
  on conflict (old_name) do update set github_id = excluded.github_id;
  return new;
end
$$;
revoke execute on function public.remember_project_move() from public, anon, authenticated;
grant execute on function public.remember_project_move() to service_role;

create trigger projects_remember_move
after update of full_name on public.projects
for each row when (
  lower(old.full_name) <> lower(new.full_name)
  and old.full_name ~ '^[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+$'
)
execute function public.remember_project_move();
