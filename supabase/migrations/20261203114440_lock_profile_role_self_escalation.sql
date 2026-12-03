-- Security fix (handover security review C1, 3 Dec 2026).
--
-- Problem: the profiles RLS policies let any signed-in user insert or update
-- their own profiles row with no column restriction. Admin status is read
-- from profiles.role (app_private.current_user_is_admin), so any MDA user,
-- reviewer or viewer could set role = 'admin' on their own row with the
-- public key and their own session.
--
-- Fix: a trigger that rejects role changes made through the API roles
-- (anon / authenticated) unless the caller is already an admin, and forces
-- self-inserted rows to the default role. The admin user-management API
-- writes with the service role, so it is unaffected. Users may still edit
-- their own full_name. Every role change is also written to an audit table.

create table if not exists public.profile_role_audit (
  id bigint generated always as identity primary key,
  profile_id uuid not null,
  old_role text,
  new_role text,
  changed_by uuid,
  db_role text not null default current_user,
  changed_at timestamptz not null default now()
);

alter table public.profile_role_audit enable row level security;

drop policy if exists "profile_role_audit_admin_select" on public.profile_role_audit;
create policy "profile_role_audit_admin_select" on public.profile_role_audit
for select to authenticated
using (app_private.current_user_is_admin());

revoke insert, update, delete on public.profile_role_audit from anon, authenticated;

create or replace function app_private.guard_profile_role()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  -- session_user/current_user inside a SECURITY DEFINER function is the owner,
  -- so read the PostgREST request role from the JWT claims instead.
  request_role text := coalesce(
    nullif(current_setting('request.jwt.claims', true), '')::json ->> 'role',
    'none'
  );
  is_api_role boolean := request_role in ('anon', 'authenticated');
begin
  if tg_op = 'INSERT' then
    if is_api_role and not app_private.current_user_is_admin() then
      new.role := 'mda_user';
    end if;
    if new.role is distinct from 'mda_user' then
      insert into public.profile_role_audit (profile_id, old_role, new_role, changed_by, db_role)
      values (new.id, null, new.role, auth.uid(), request_role);
    end if;
    return new;
  end if;

  if new.role is distinct from old.role then
    if is_api_role and not app_private.current_user_is_admin() then
      raise exception 'Only an administrator can change a user''s role'
        using errcode = '42501';
    end if;
    insert into public.profile_role_audit (profile_id, old_role, new_role, changed_by, db_role)
    values (new.id, old.role, new.role, auth.uid(), request_role);
  end if;
  return new;
end;
$$;

revoke all on function app_private.guard_profile_role() from public, anon, authenticated;

drop trigger if exists guard_profile_role on public.profiles;
create trigger guard_profile_role
before insert or update on public.profiles
for each row execute function app_private.guard_profile_role();
