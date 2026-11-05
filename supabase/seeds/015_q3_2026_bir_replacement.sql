-- Official Q3 2026 BIR replaces the provisional Q3 MDA monthly returns.
--
-- Source: Kano State 2026 Q3 Budget Performance Report (published 30 Oct 2026)
--   http://budget.kn.gov.ng/wp-content/uploads/2026/10/KANO-STATE-2026-Q3-BPR-FINAL-Basil_CR.pdf
--   SHA-256 83d3c433cc0824add7bb9b03f9aca94f275957c3197fdbd4c70a6c5f9cf5ce82, 64 pages
-- Figures: the "Actual Q3" column of the health (0521*) rows, parsed by
-- scripts/bir/parse.py (0 failing checks):
--   expenditure by MDA x class  pages 22 (personnel), 27 (overhead), 31 (capital)
--   revenue by MDA              page 10
-- The ledger's Q1 + Q2 equal the BIR's "YTD - Q3" for every MDA (expenditure
-- and revenue, to the kobo), so after this load the ledger's Jan-Sep matches
-- the BIR's year-to-date column.
--
-- Same shape as seeds/013 (Q2):
--   * Q1 and Q2 unchanged;
--   * archives every Q3 health expenditure row (243 provisional MDA-2026Q3
--     import rows + 2 form-entered KCHIMA rows) into archived_ledger_entries;
--   * one expenditure row per MDA and class (BPR-2026Q3-AGG-EXP-...), with a
--     matching release (BPR-2026Q3-AGG-REL-...);
--   * replaces Q3 revenue actuals with one aggregate row per MDA
--     (Q3-AGGREGATE line + BPR-2026Q3-AGG-REV-... funding row) and retires the
--     11 revenue lines that existed only for the provisional returns.
-- monthly_expenditure_tracking (Jul-Sep returns) is a reconciliation source
-- and stays as it is.
--
-- Idempotent: the deterministic import-batch id makes a second run a no-op.

begin;

select pg_advisory_xact_lock(hashtext('budget-tracker:2026-q3-bir-replacement'));

create temporary table q3_bir_expenditure_target (
  mda_code text not null,
  component text not null check (component in ('personnel', 'overhead', 'capital')),
  amount numeric(18,2) not null check (amount > 0),
  primary key (mda_code, component)
) on commit drop;

insert into q3_bir_expenditure_target (mda_code, component, amount) values
  ('052100100100', 'personnel',  1253892300.00),
  ('052100100100', 'overhead',     83838107.28),
  ('052100100100', 'capital',   42040515204.27),
  ('052100300100', 'personnel',  5973906473.50),
  ('052100300100', 'overhead',    848312631.73),
  ('052100300100', 'capital',     187675696.89),
  ('052100300200', 'overhead',    138973218.38),
  ('052100400100', 'overhead',     49325250.00),
  ('052100400200', 'overhead',     17258882.00),
  ('052100400300', 'overhead',      7843350.00),
  ('052100400400', 'overhead',     14596350.00),
  ('052100400600', 'overhead',     18353300.00),
  ('052100400700', 'overhead',      3519000.00),
  ('052100400800', 'overhead',     12455000.00),
  ('052100500100', 'personnel',    93993173.76),
  ('052100500100', 'overhead',    278592308.55),
  ('052100500100', 'capital',    4992730196.78),
  ('052100600100', 'overhead',      2779000.00),
  ('052100800100', 'overhead',    448732699.81),
  ('052100800100', 'capital',    2607399943.88),
  ('052100900100', 'overhead',     39176309.00),
  ('052100900100', 'capital',     221573672.41),
  ('052101100100', 'overhead',      1500000.00),
  ('052101100100', 'capital',      40000000.00),
  ('052101300100', 'overhead',      8898383.77),
  ('052101300100', 'capital',     126102396.75),
  ('052101400100', 'overhead',     30702000.00),
  ('052101400100', 'capital',      72939347.00),
  ('052102000100', 'overhead',       442539.00),
  ('052103000100', 'overhead',     45593900.00),
  ('052104000100', 'overhead',     25180910.00),
  ('052104000100', 'capital',     100000000.00);

create temporary table q3_bir_revenue_target (
  mda_code text primary key,
  amount numeric(18,2) not null check (amount > 0)
) on commit drop;

insert into q3_bir_revenue_target (mda_code, amount) values
  ('052100100100', 28871735238.74),
  ('052100300100',  2773337385.97),
  ('052100300200',    44147825.00),
  ('052100400100',    50282235.00),
  ('052100400800',    25105500.00),
  ('052100500100',  1088607880.41),
  ('052100800100',  1119727837.30),
  ('052100900100',  1165071379.57),
  ('052101100100',     8130000.00),
  ('052101300100',  4436603288.35),
  ('052101400100',   732561685.47);

create temporary table q3_bir_control (should_apply boolean not null) on commit drop;

insert into q3_bir_control (should_apply)
select not exists (
  select 1 from public.admin_import_batches
  where id = md5('2026-q3-bir-replacement')::uuid and status = 'imported'
);

-- Revenue lines created on 16 Oct 2026 only to hold provisional Q3 receipts
-- (10 SMOH donor receipts coded 13020102, DMA in-kind commodities). The MAWSH
-- Q3-AGGREGATE line from that day is reused below.
create temporary table q3_provisional_revenue_lines on commit drop as
select line.id
from public.budget_line_revenues line
join public.mdas m on m.id = line.mda_id
where line.fiscal_year = 2026
  and m.code like '0521%'
  and line.created_at >= '2026-10-16' and line.created_at < '2026-10-17'
  and line.economic_code <> 'Q3-AGGREGATE'
  and not exists (
    select 1 from public.budget_line_revenue_actuals a
    where a.budget_line_revenue_id = line.id and a.quarter <> 3
  );

do $preflight$
declare
  n bigint;
  total numeric(18,2);
begin
  if not (select should_apply from q3_bir_control) then
    return;
  end if;

  if exists (
    select 1 from public.budget_implementation_report_publications
    where fiscal_year = 2026 and quarter = 3
  ) then
    raise exception 'Q3 FY2026 is already published; publish after this load, not before.'
      using errcode = '55000';
  end if;

  if (
    select count(*) from (
      select mda_code from q3_bir_expenditure_target
      union select mda_code from q3_bir_revenue_target
    ) t
    where not exists (select 1 from public.mdas m where m.code = t.mda_code)
  ) > 0 then
    raise exception 'One or more target MDA codes are missing from mdas.';
  end if;

  if (select sum(amount) from q3_bir_expenditure_target) <> 59786801544.76
     or (select sum(amount) from q3_bir_revenue_target) <> 40315310255.81 then
    raise exception 'Target totals do not equal the BIR health Q3 totals.';
  end if;

  select count(*), coalesce(sum(ee.amount), 0) into n, total
  from public.expenditure_entries ee join public.mdas m on m.id = ee.mda_id
  where ee.fiscal_year = 2026 and ee.quarter = 3 and m.code like '0521%';
  if n <> 245 or total <> 53111272757.79 then
    raise exception 'Q3 expenditure preflight mismatch: expected 245 rows / 53111272757.79, found % / %.', n, total;
  end if;

  if exists (
    select 1 from public.expenditure_entries ee join public.mdas m on m.id = ee.mda_id
    where ee.fiscal_year = 2026 and ee.quarter = 3 and m.code like '0521%'
      and ee.voucher_ref_no not like 'MDA-2026Q3-%'
      and ee.public_id not in ('EL-2026-1189', 'EL-2026-1190')
  ) then
    raise exception 'Unexpected Q3 expenditure rows found (new entries since the 5 Nov review).';
  end if;

  select count(*) into n
  from public.funding_entries fe join public.mdas m on m.id = fe.mda_id
  where fe.fiscal_year = 2026 and fe.quarter = 3 and m.code like '0521%';
  if n <> 0 then
    raise exception 'Q3 funding preflight mismatch: expected 0 rows, found %.', n;
  end if;

  select count(*), coalesce(sum(a.amount), 0) into n, total
  from public.budget_line_revenue_actuals a
  join public.budget_line_revenues line on line.id = a.budget_line_revenue_id
  join public.mdas m on m.id = line.mda_id
  where line.fiscal_year = 2026 and a.quarter = 3 and m.code like '0521%';
  if n <> 18 or total <> 29993696454.17 then
    raise exception 'Q3 revenue preflight mismatch: expected 18 rows / 29993696454.17, found % / %.', n, total;
  end if;

  if (select count(*) from q3_provisional_revenue_lines) <> 11 then
    raise exception 'Expected 11 provisional Q3 revenue lines, found %.',
      (select count(*) from q3_provisional_revenue_lines);
  end if;
end;
$preflight$;

-- Archive the provisional rows with their comments, audit trail and attachments.
insert into public.archived_ledger_entries (
  entry_type, original_entry_id, public_id, fiscal_year, quarter, mda_id,
  archive_reason, entry_snapshot, comments_snapshot, audit_snapshot,
  attachments_snapshot, archived_by
)
select
  'expenditure_entry', ee.id, ee.public_id, ee.fiscal_year, ee.quarter, ee.mda_id,
  'Replaced by the official Q3 2026 BIR (KANO-STATE-2026-Q3-BPR-FINAL-Basil_CR.pdf); source SHA-256 83d3c433cc0824add7bb9b03f9aca94f275957c3197fdbd4c70a6c5f9cf5ce82.',
  to_jsonb(ee) || jsonb_build_object(
    'data_quality_warnings', coalesce((
      select jsonb_agg(to_jsonb(w) order by w.created_at)
      from public.entry_data_quality_warnings w
      where w.entry_type = 'expenditure_entry' and w.entry_id = ee.id
    ), '[]'::jsonb),
    'funding_allocations', coalesce((
      select jsonb_agg(to_jsonb(fa) order by fa.created_at)
      from public.expenditure_funding_allocations fa
      where fa.expenditure_entry_id = ee.id
    ), '[]'::jsonb)
  ),
  coalesce((
    select jsonb_agg(to_jsonb(c) order by c.created_at)
    from public.entry_comments c
    where c.entry_type = 'expenditure_entry' and c.entry_id = ee.id
  ), '[]'::jsonb),
  coalesce((
    select jsonb_agg(to_jsonb(a) order by a.created_at)
    from public.entry_audit_events a
    where a.entity_type = 'expenditure_entries' and a.entity_id = ee.id
  ), '[]'::jsonb),
  coalesce((
    select jsonb_agg(to_jsonb(at) order by at.created_at)
    from public.entry_attachments at
    where at.entry_type = 'expenditure_entry' and at.entry_id = ee.id
  ), '[]'::jsonb),
  '00000000-0000-0000-0000-000000000001'::uuid
from public.expenditure_entries ee
join public.mdas m on m.id = ee.mda_id
where (select should_apply from q3_bir_control)
  and ee.fiscal_year = 2026 and ee.quarter = 3 and m.code like '0521%'
on conflict (entry_type, original_entry_id) do nothing;

create temporary table q3_archived_ids on commit drop as
select ee.id
from public.expenditure_entries ee
join public.mdas m on m.id = ee.mda_id
where (select should_apply from q3_bir_control)
  and ee.fiscal_year = 2026 and ee.quarter = 3 and m.code like '0521%';

delete from public.entry_comments c
where c.entry_type = 'expenditure_entry' and c.entry_id in (select id from q3_archived_ids);
delete from public.entry_attachments at
where at.entry_type = 'expenditure_entry' and at.entry_id in (select id from q3_archived_ids);
delete from public.entry_data_quality_warnings w
where w.entry_type = 'expenditure_entry' and w.entry_id in (select id from q3_archived_ids);
-- expenditure_funding_allocations cascade.
delete from public.expenditure_entries ee where ee.id in (select id from q3_archived_ids);

-- Revenue: drop the provisional Q3 actuals, retire their one-off lines.
delete from public.budget_line_revenue_actuals a
using public.budget_line_revenues line, public.mdas m
where (select should_apply from q3_bir_control)
  and line.id = a.budget_line_revenue_id and m.id = line.mda_id
  and line.fiscal_year = 2026 and a.quarter = 3 and m.code like '0521%';

update public.budget_line_revenues line
set active = false, updated_at = now()
where (select should_apply from q3_bir_control)
  and line.id in (select id from q3_provisional_revenue_lines);

insert into public.budget_line_revenues (
  id, fiscal_year, mda_id, stream, economic_code, economic_description,
  receipt_description, approved_amount, source_label, source_row_number, active
)
select
  md5('2026-q3-bir-revenue-aggregate-line:' || t.mda_code)::uuid,
  2026, m.id, 'recurrent', 'Q3-AGGREGATE',
  'AGGREGATE TOTAL REVENUE (RECURRENT + CAPITAL RECEIPTS)',
  'MDA-level Q3 total from the official Q3 2026 BIR (page 10)',
  0,
  'Official Q3 2026 BIR | SHA-256 83d3c433cc0824add7bb9b03f9aca94f275957c3197fdbd4c70a6c5f9cf5ce82',
  null, true
from q3_bir_revenue_target t
join public.mdas m on m.code = t.mda_code
where (select should_apply from q3_bir_control)
on conflict (fiscal_year, mda_id, stream, economic_code, (coalesce(source_row_number, -1)))
do update set
  economic_description = excluded.economic_description,
  receipt_description = excluded.receipt_description,
  approved_amount = 0,
  source_label = excluded.source_label,
  active = true,
  updated_at = now();

insert into public.budget_line_revenue_actuals (id, budget_line_revenue_id, quarter, amount, source_label)
select
  md5('2026-q3-bir-revenue-aggregate-actual:' || t.mda_code)::uuid,
  line.id, 3, t.amount,
  'Official Q3 2026 BIR | SHA-256 83d3c433cc0824add7bb9b03f9aca94f275957c3197fdbd4c70a6c5f9cf5ce82'
from q3_bir_revenue_target t
join public.mdas m on m.code = t.mda_code
join public.budget_line_revenues line
  on line.fiscal_year = 2026 and line.mda_id = m.id and line.stream = 'recurrent'
 and line.economic_code = 'Q3-AGGREGATE' and coalesce(line.source_row_number, -1) = -1
where (select should_apply from q3_bir_control);

-- One expenditure row per MDA x class.
insert into public.expenditure_entries (
  id, transaction_date, mda_id, expenditure_category_id, programme_area_id,
  is_phc, amount, voucher_ref_no, payment_method_id, remarks, entered_by, origin
)
select
  md5('2026-q3-bir-expenditure-aggregate:' || t.mda_code || ':' || t.component)::uuid,
  date '2026-09-30', m.id, category.id, programme.id, false, t.amount,
  'BPR-2026Q3-AGG-EXP-' || t.mda_code || '-'
    || case t.component when 'personnel' then 'PERS' when 'overhead' then 'OVER' else 'CAPI' end,
  payment.id,
  'Official Q3 2026 BIR | ' || initcap(t.component) || ' total | Source SHA-256 '
    || '83d3c433cc0824add7bb9b03f9aca94f275957c3197fdbd4c70a6c5f9cf5ce82',
  '00000000-0000-0000-0000-000000000001'::uuid,
  'bpr'
from q3_bir_expenditure_target t
join public.mdas m on m.code = t.mda_code
join public.expenditure_categories category on category.slug = case t.component
    when 'personnel' then 'personnel-costs'
    when 'overhead' then 'overhead-running-costs'
    else 'capital-expenditure'
  end
join public.programme_areas programme on programme.slug = 'other'
join public.payment_methods payment on lower(payment.name) = 'gifmis'
where (select should_apply from q3_bir_control);

-- Matching releases keep funding and expenditure balanced, as in Q2.
insert into public.funding_entries (
  id, transaction_date, mda_id, funding_source_id, programme_area_id,
  amount, reference_no, remarks, entered_by, origin
)
select
  md5('2026-q3-bir-expenditure-funding-aggregate:' || t.mda_code || ':' || t.component)::uuid,
  date '2026-09-30', m.id, source.id, programme.id, t.amount,
  'BPR-2026Q3-AGG-REL-' || t.mda_code || '-'
    || case t.component when 'personnel' then 'PERS' when 'overhead' then 'OVER' else 'CAPI' end,
  'Aggregate Q3 release matching the official Q3 2026 BIR MDA/class expenditure.',
  '00000000-0000-0000-0000-000000000001'::uuid,
  'bpr'
from q3_bir_expenditure_target t
join public.mdas m on m.code = t.mda_code
join public.funding_sources source on source.slug = 'kano-state-govt-budget-release'
join public.programme_areas programme on programme.slug = 'other'
where (select should_apply from q3_bir_control);

-- The BIR prints one revenue total per MDA, with no split by source.
insert into public.funding_entries (
  id, transaction_date, mda_id, funding_source_id, programme_area_id,
  amount, reference_no, remarks, entered_by, origin
)
select
  md5('2026-q3-bir-revenue-funding-aggregate:' || t.mda_code)::uuid,
  date '2026-09-30', m.id, source.id, programme.id, t.amount,
  'BPR-2026Q3-AGG-REV-' || t.mda_code,
  'Aggregate Q3 total revenue from the official Q3 2026 BIR; the BIR does not split it by source.',
  '00000000-0000-0000-0000-000000000001'::uuid,
  'bpr'
from q3_bir_revenue_target t
join public.mdas m on m.code = t.mda_code
join public.funding_sources source on source.slug = 'other'
join public.programme_areas programme on programme.slug = 'other'
where (select should_apply from q3_bir_control);

insert into public.expenditure_funding_allocations (expenditure_entry_id, funding_source_id, amount)
select ee.id, source.id, t.amount
from q3_bir_expenditure_target t
join public.expenditure_entries ee
  on ee.id = md5('2026-q3-bir-expenditure-aggregate:' || t.mda_code || ':' || t.component)::uuid
join public.funding_sources source on source.slug = 'kano-state-govt-budget-release'
where (select should_apply from q3_bir_control);

insert into public.admin_import_batches (
  id, import_type, source_file_name, storage_path, status, summary, created_by, completed_at
)
select
  md5('2026-q3-bir-replacement')::uuid,
  'bpr_quarterly_actuals',
  'KANO-STATE-2026-Q3-BPR-FINAL-Basil_CR.pdf',
  null,
  'imported',
  jsonb_build_object(
    'fiscal_year', 2026,
    'quarter', 3,
    'mode', 'aggregate_mda_component_replacement',
    'source_url', 'http://budget.kn.gov.ng/wp-content/uploads/2026/10/KANO-STATE-2026-Q3-BPR-FINAL-Basil_CR.pdf',
    'source_sha256', '83d3c433cc0824add7bb9b03f9aca94f275957c3197fdbd4c70a6c5f9cf5ce82',
    'source_pages', jsonb_build_object('revenue', 10, 'personnel', 22, 'overhead', 27, 'capital', 31),
    'archived_expenditure_entries', 245,
    'replaced_revenue_actuals', 18,
    'retired_revenue_lines', 11,
    'inserted_expenditure_entries', 32,
    'inserted_funding_entries', 43,
    'inserted_revenue_actuals', 11,
    'target_expenditure_total', 59786801544.76,
    'target_revenue_total', 40315310255.81,
    'note', 'Ledger Q1+Q2 equal the BIR YTD minus Q3 for every MDA; PHCMB personnel YTD is one kobo below the BIR because the BIR rounds its YTD column.'
  ),
  '00000000-0000-0000-0000-000000000001'::uuid,
  now()
where (select should_apply from q3_bir_control);

commit;

select jsonb_build_object(
  'q3_expenditure', (
    select jsonb_build_object('rows', count(*), 'amount', sum(ee.amount))
    from public.expenditure_entries ee join public.mdas m on m.id = ee.mda_id
    where ee.fiscal_year = 2026 and ee.quarter = 3 and m.code like '0521%'
  ),
  'q3_funding', (
    select jsonb_build_object('rows', count(*), 'amount', sum(fe.amount))
    from public.funding_entries fe join public.mdas m on m.id = fe.mda_id
    where fe.fiscal_year = 2026 and fe.quarter = 3 and m.code like '0521%'
  ),
  'q3_revenue', (
    select jsonb_build_object('rows', count(*), 'amount', sum(a.amount))
    from public.budget_line_revenue_actuals a
    join public.budget_line_revenues line on line.id = a.budget_line_revenue_id
    join public.mdas m on m.id = line.mda_id
    where line.fiscal_year = 2026 and a.quarter = 3 and m.code like '0521%'
  ),
  'ytd_expenditure', (
    select sum(ee.amount)
    from public.expenditure_entries ee join public.mdas m on m.id = ee.mda_id
    where ee.fiscal_year = 2026 and m.code like '0521%'
  ),
  'archived_q3', (
    select count(*) from public.archived_ledger_entries
    where archive_reason like 'Replaced by the official Q3 2026 BIR%'
  )
) as replacement_result;
