-- Security fix (handover security review S-06, 3 Dec 2026).
--
-- 1. entry_audit_events is written only by the SECURITY DEFINER trigger
--    app_private.audit_row_change. API roles had table-level INSERT, UPDATE
--    and DELETE grants (RLS let admins insert rows directly). Revoke them so
--    the log is append-only through triggers: nobody signed in, admins
--    included, can add, edit or remove an audit row through the API.
-- 2. MDA membership changes (who can enter data for which MDA) were not
--    audited. Add the same audit trigger to user_mda_memberships.

drop policy if exists "audit_insert_system_or_admin" on public.entry_audit_events;
revoke insert, update, delete, truncate on public.entry_audit_events from anon, authenticated;

drop trigger if exists audit_user_mda_memberships on public.user_mda_memberships;
create trigger audit_user_mda_memberships
after insert or update or delete on public.user_mda_memberships
for each row execute function app_private.audit_row_change();
