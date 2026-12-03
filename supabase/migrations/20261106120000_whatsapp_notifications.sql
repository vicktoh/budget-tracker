-- WhatsApp notifications: phone numbers with consent, the admin-managed list
-- of Commissioners and system admins, per-user WhatsApp preferences and the
-- WhatsApp outbox.
--
-- Nothing here sends a message. Sending is controlled by the app's
-- WHATSAPP_MODE (off by default; see docs/whatsapp.md).

begin;

-- ---------------------------------------------------------------------------
-- Contacts. One row per number we may message:
--   * a platform user's own number, added under Settings -> Notifications
--     (user_id set, list_role null), or
--   * a Commissioner or system admin on the admin-managed list
--     (list_role set, user_id null). These people need no platform account.
-- Consent is required to exist at all. Replying STOP sets opted_out_at on
-- every row with that number; START clears it.
-- ---------------------------------------------------------------------------
create table public.whatsapp_contacts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid unique references public.profiles(id) on delete cascade,
  list_role text check (list_role in ('commissioner', 'system_admin')),
  name text,
  title text,
  phone_e164 text not null check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  consent_at timestamptz not null default now(),
  -- How consent was obtained, for list entries (e.g. "Agreed by phone, 6 Nov").
  consent_note text,
  -- Reports a list entry receives. Platform users' choices live in
  -- notification_preferences.
  executive_summary boolean not null default true,
  quarter_published boolean not null default true,
  -- Admins deactivate list entries instead of deleting them.
  active boolean not null default true,
  opted_out_at timestamptz,
  opt_out_source text check (opt_out_source in ('reply_stop', 'settings', 'admin')),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint whatsapp_contacts_user_or_list check ((user_id is null) <> (list_role is null)),
  constraint whatsapp_contacts_list_name check (
    list_role is null or (name is not null and length(btrim(name)) > 0)
  )
);

create unique index whatsapp_contacts_list_phone_key
  on public.whatsapp_contacts (phone_e164)
  where list_role is not null;
create index idx_whatsapp_contacts_phone on public.whatsapp_contacts (phone_e164);

create trigger set_whatsapp_contacts_updated_at
  before update on public.whatsapp_contacts
  for each row execute function app_private.touch_updated_at();

alter table public.whatsapp_contacts enable row level security;

-- Users manage their own number; Admins manage the list and can see every row.
create policy "whatsapp_contacts_select" on public.whatsapp_contacts
for select to authenticated
using (user_id = (select auth.uid()) or (select app_private.current_user_is_admin()));

create policy "whatsapp_contacts_insert" on public.whatsapp_contacts
for insert to authenticated
with check (
  (user_id = (select auth.uid()) and list_role is null)
  or ((select app_private.current_user_is_admin()) and list_role is not null)
);

create policy "whatsapp_contacts_update" on public.whatsapp_contacts
for update to authenticated
using (user_id = (select auth.uid()) or ((select app_private.current_user_is_admin()) and list_role is not null))
with check (
  (user_id = (select auth.uid()) and list_role is null)
  or ((select app_private.current_user_is_admin()) and list_role is not null)
);

create policy "whatsapp_contacts_delete" on public.whatsapp_contacts
for delete to authenticated
using (user_id = (select auth.uid()) or ((select app_private.current_user_is_admin()) and list_role is not null));

-- ---------------------------------------------------------------------------
-- Per-user WhatsApp preferences, next to the email ones. They only take effect
-- once the user has added a number and consented, so they default to on.
-- ---------------------------------------------------------------------------
alter table public.notification_preferences
  add column whatsapp_executive_summary boolean not null default true,
  add column whatsapp_monthly_reminder boolean not null default true,
  add column whatsapp_quarter_published boolean not null default true;

-- ---------------------------------------------------------------------------
-- Outbox. Same shape and claim rules as email_delivery_events.
--   dry_run  = recorded while WHATSAPP_MODE=dry_run; never sent
--   sent / delivered / read / failed are updated from Meta's status webhook
-- ---------------------------------------------------------------------------
create table public.whatsapp_delivery_events (
  id uuid primary key default gen_random_uuid(),
  contact_id uuid references public.whatsapp_contacts(id) on delete set null,
  recipient_id uuid references public.profiles(id) on delete set null,
  recipient_name text not null,
  phone_e164 text not null,
  template_key text not null check (template_key in ('executive_summary', 'monthly_reminder', 'quarter_published')),
  template_name text not null,
  payload jsonb not null default '{}'::jsonb,
  dedupe_key text not null unique,
  status text not null default 'queued'
    check (status in ('dry_run', 'queued', 'sending', 'sent', 'delivered', 'read', 'failed', 'skipped')),
  attempts integer not null default 0,
  last_attempt_at timestamptz,
  provider_message_id text,
  error_message text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  status_updated_at timestamptz
);

create index idx_whatsapp_delivery_events_queued
  on public.whatsapp_delivery_events (created_at)
  where status = 'queued';
create index idx_whatsapp_delivery_events_message
  on public.whatsapp_delivery_events (provider_message_id)
  where provider_message_id is not null;

alter table public.whatsapp_delivery_events enable row level security;

create policy "whatsapp_delivery_admin_select" on public.whatsapp_delivery_events
for select to authenticated
using ((select app_private.current_user_is_admin()));

-- Claims up to p_limit queued rows for one dispatch run (see
-- claim_email_deliveries for the rules; they are the same).
create or replace function public.claim_whatsapp_deliveries(p_limit integer default 25)
returns setof public.whatsapp_delivery_events
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  update public.whatsapp_delivery_events
  set status = 'queued'
  where status = 'sending'
    and last_attempt_at < now() - interval '10 minutes';

  return query
  update public.whatsapp_delivery_events event
  set status = 'sending',
      attempts = event.attempts + 1,
      last_attempt_at = now()
  where event.id in (
    select queued.id
    from public.whatsapp_delivery_events queued
    where queued.status = 'queued'
      and (
        queued.last_attempt_at is null
        or queued.last_attempt_at < now() - make_interval(mins => queued.attempts * 2)
      )
    order by queued.created_at
    limit greatest(1, least(p_limit, 100))
    for update skip locked
  )
  returning event.*;
end;
$$;

revoke all on function public.claim_whatsapp_deliveries(integer) from public;
revoke all on function public.claim_whatsapp_deliveries(integer) from anon;
revoke all on function public.claim_whatsapp_deliveries(integer) from authenticated;
grant execute on function public.claim_whatsapp_deliveries(integer) to service_role;

commit;
