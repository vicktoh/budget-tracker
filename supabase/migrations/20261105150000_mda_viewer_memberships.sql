-- MDA Viewers: read-only access limited to one MDA.
--
-- The official desk-officer list (Nov 2026) gives each MDA one or two desk
-- officers who report data, and other staff (accountants, bursars, the PS,
-- directors) who should see their own MDA's figures without entering them.
--
-- Those staff are MDA users (profiles.role = 'mda_user') whose membership on
-- the MDA is 'viewer'. Nothing else changes in the database:
--   - app_private.current_user_can_view_mda() already accepts any membership,
--     so a viewer membership grants SELECT on the MDA's ledger rows (and lets
--     the user comment, as statewide Viewers can);
--   - current_user_can_submit_funding_for_mda / ..._expenditure_for_mda check
--     for the submitter roles explicitly, so a viewer cannot insert or edit.
-- Statewide oversight Viewers keep using profiles.role = 'reviewer'.

begin;

alter table public.user_mda_memberships
  drop constraint if exists user_mda_memberships_membership_role_check;
alter table public.user_mda_memberships
  add constraint user_mda_memberships_membership_role_check
  check (membership_role in ('funding_submitter', 'expenditure_submitter', 'viewer'));

comment on column public.user_mda_memberships.membership_role is
  'funding_submitter | expenditure_submitter: may enter that ledger for the MDA. viewer: read-only access to the MDA. Statewide Viewers use profiles.role = reviewer and carry no memberships.';

commit;
