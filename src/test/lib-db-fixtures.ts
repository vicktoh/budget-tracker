import type { ValidatedFundingEntry } from "@/lib/funding/validation";
import type { ValidatedExpenditureEntry } from "@/lib/expenditure/validation";

export const fundingValues: ValidatedFundingEntry = {
  transaction_date: "2026-08-15",
  mda_id: "mda-1",
  programme_area_id: "pa-1",
  funding_source_id: "fs-1",
  amount: 1500,
  reference_no: "REF-1",
  remarks: "note",
  fiscal_year: 2026,
  quarter: 3,
};

export const expenditureValues: ValidatedExpenditureEntry = {
  transaction_date: "2026-08-20",
  mda_id: "mda-1",
  programme_area_id: "pa-1",
  expenditure_category_id: "cat-1",
  expenditure_item_id: "item-1",
  approved_budget_line_id: "line-1",
  aop_activity_id: null,
  is_phc: true,
  lga_id: "lga-1",
  facility_id: "fac-1",
  amount: 900,
  funding_allocations: [
    { funding_source_id: "fs-1", amount: 600 },
    { funding_source_id: "fs-2", amount: 300 },
  ],
  voucher_ref_no: "PV-1",
  payment_method_id: "pm-1",
  remarks: null,
  fiscal_year: 2026,
  quarter: 3,
};

export const dbError = { message: "boom", code: "42501" };
