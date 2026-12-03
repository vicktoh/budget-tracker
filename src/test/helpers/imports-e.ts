import type { ImportBatchRow, ImportRowRecord } from "@/lib/imports/server";

export function makeBatch(overrides: Partial<ImportBatchRow> = {}): ImportBatchRow {
  return {
    id: "batch-1",
    created_by: "user-1",
    ledger_type: "expenditure",
    status: "ready_for_review",
    source_file_name: "payments.xlsx",
    source_format: "xlsx",
    source_storage_path: "imports/batch-1.xlsx",
    source_sha256: "abc",
    source_size_bytes: 2048,
    sheets: [
      { name: "Payments", state: "visible", rowCount: 10 },
      { name: "Budget", state: "visible", rowCount: 5 },
    ],
    sheet_name: "Payments",
    header_row_number: 1,
    headers: ["Date", "MDA", "Amount", "Voucher", "Category"],
    mapping: { transaction_date: "Date", mda: "MDA", amount: "Amount", voucher_ref_no: "Voucher" },
    options: {},
    extraction: {},
    revision: 1,
    plan_hash: "plan-1",
    summary: {},
    receipt: null,
    last_error: null,
    created_at: "2026-11-01T10:00:00Z",
    updated_at: "2026-11-01T10:00:00Z",
    committed_at: null,
    ...overrides,
  };
}

export function makeRow(overrides: Partial<ImportRowRecord> = {}): ImportRowRecord {
  return {
    id: "row-1",
    batch_id: "batch-1",
    source_row_number: 2,
    raw: { Date: "2026-05-04", MDA: "SMOH", Amount: "1000", Voucher: "PV-1", Category: "Drugs" },
    source_meta: {} as ImportRowRecord["source_meta"],
    overrides: {},
    proposed: { mda_id: "mda-a", transaction_date: "2026-05-04", amount: "1000.00" },
    disposition: "eligible",
    issues: [],
    user_excluded: false,
    committed_entry_id: null,
    committed_public_id: null,
    ...overrides,
  };
}
