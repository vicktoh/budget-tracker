// @vitest-environment node
import { describe, expect, it } from "vitest";
import { validateBatch, type RowResult, type StagedRowInput, type ValidationContext } from "@/lib/imports/validate";

const MDA = "00000000-0000-0000-0000-00000000000a";

function ctx(overrides: Partial<ValidationContext> = {}): ValidationContext {
  return {
    ledger: "expenditure",
    mapping: {
      transaction_date: "Date",
      mda: "MDA",
      programme_area: "Programme",
      amount: "Amount",
      expenditure_category: "Category",
      expenditure_item: "Item",
      payment_method: "Method",
      voucher_ref_no: "Voucher",
      funding_source: "Source",
      aop_activity_code: "AOP",
      lga: "LGA",
      facility: "Facility",
      remarks: "Remarks",
    },
    options: { date_convention: null, default_mda_id: null },
    reference: {
      mdas: [
        { id: MDA, name: "Ministry of Health", code: "052100100100", abbreviation: "MoH", active: true },
        { id: "inactive-mda", name: "Old Board", code: "052100900100", abbreviation: "OB", active: false },
      ],
      programmeAreas: [
        { id: "p1", name: "Malaria", slug: "malaria", active: true },
        { id: "p-dup1", name: "Nutrition", slug: "nutrition-a", active: true },
        { id: "p-dup2", name: "Nutrition", slug: "nutrition-b", active: true },
        { id: "p-old", name: "Retired", slug: "retired", active: false },
        { id: "p-other", name: "Other", slug: "other", active: true },
      ],
      fundingSources: [{ id: "s1", name: "State Budget Release", slug: "state-budget-release", active: true }],
      expenditureCategories: [{ id: "c1", name: "Drugs", slug: "drugs", active: true }],
      expenditureItems: [
        { id: "i1", name: "ACTs", slug: "acts", active: true, expenditure_category_id: "c1" },
        { id: "i2", name: "Gloves", slug: "gloves", active: true, expenditure_category_id: "other-cat" },
      ],
      paymentMethods: [{ id: "pm1", name: "Transfer", slug: "transfer", active: true }],
      lgas: [{ id: "lga1", name: "Bebeji", active: true }],
      facilities: [
        { id: "f1", name: "PHC Bebeji", lga_id: "lga1", facility_type: "phc", active: true },
        { id: "f2", name: "General Hospital Bebeji", lga_id: "lga1", facility_type: "hospital", active: true },
      ],
      aopActivities: [
        { id: "a1", activity_code: "AOP-1", mda_id: MDA, fiscal_year: 2026, active: true },
        { id: "a2", activity_code: "AOP-2", mda_id: MDA, fiscal_year: 2026, active: true },
        { id: "a3", activity_code: "AOP-2", mda_id: MDA, fiscal_year: 2026, active: true },
        { id: "a4", activity_code: "AOP-3", mda_id: MDA, fiscal_year: 2026, active: false },
      ],
    },
    permittedMdaIds: "all",
    publishedPeriods: new Set(),
    existingEntries: new Map(),
    today: "2026-10-13",
    ...overrides,
  };
}

const BASE = {
  Date: "2026-07-02",
  MDA: "MoH",
  Programme: "Malaria",
  Amount: "500",
  Category: "Drugs",
  Item: "",
  Method: "Transfer",
  Voucher: "PV-1",
  Source: "State Budget Release",
  AOP: "",
  LGA: "",
  Facility: "",
  Remarks: "",
};

let seq = 0;
function input(raw: Partial<typeof BASE>, extra: Partial<StagedRowInput> = {}): StagedRowInput {
  seq++;
  return { id: `r${seq}`, sourceRowNumber: seq + 1, raw: { ...BASE, ...raw }, overrides: {}, meta: {}, userExcluded: false, ...extra };
}

const codes = (result: RowResult) => result.issues.map((i) => i.code);
const one = (raw: Partial<typeof BASE>, c: ValidationContext = ctx(), extra: Partial<StagedRowInput> = {}) =>
  validateBatch([input(raw, extra)], c)[0];

describe("reference resolution edge cases", () => {
  it("flags ambiguous and inactive values", () => {
    expect(codes(one({ Programme: "Nutrition" }))).toContain("reference_ambiguous");
    expect(codes(one({ Programme: "Retired" }))).toContain("reference_inactive");
  });

  it("matches MDAs by exact code and reports inactive MDAs", () => {
    expect(one({ MDA: "052100100100" }).disposition).toBe("eligible");
    expect(codes(one({ MDA: "052100900100" }))).toContain("reference_inactive");
  });

  it("explains a dropped leading zero in an MDA code", () => {
    const result = one({ MDA: "52100100100" });
    const issue = result.issues.find((i) => i.field === "mda")!;
    expect(issue.code).toBe("reference_unknown");
    expect(issue.message).toMatch(/dropped a leading zero/);
  });

  it("resolves items only under the chosen category", () => {
    expect(one({ Item: "ACTs" }).proposed).toMatchObject({ expenditure_item_id: "i1" });
    expect(codes(one({ Item: "Gloves" }))).toContain("reference_unknown");
  });
});

describe("AOP activity codes", () => {
  it("links a unique active code and blocks ambiguous, inactive or unknown codes", () => {
    expect(one({ AOP: "aop-1" }).proposed).toMatchObject({ aop_activity_id: "a1" });
    expect(codes(one({ AOP: "AOP-2" }))).toContain("aop_ambiguous");
    expect(codes(one({ AOP: "AOP-3" }))).toContain("reference_inactive");
    expect(codes(one({ AOP: "AOP-9" }))).toContain("reference_unknown");
  });
});

describe("PHC rows", () => {
  it("needs both LGA and facility", () => {
    expect(codes(one({ LGA: "Bebeji" }))).toContain("phc_facility_missing");
    expect(codes(one({ Facility: "PHC Bebeji" }))).toContain("phc_lga_missing");
  });

  it("accepts a PHC facility in the LGA and rejects other facility types", () => {
    expect(one({ LGA: "Bebeji", Facility: "PHC Bebeji" }).proposed).toMatchObject({ lga_id: "lga1", facility_id: "f1" });
    expect(codes(one({ LGA: "Bebeji", Facility: "General Hospital Bebeji" }))).toContain("phc_facility_type");
    expect(codes(one({ LGA: "Bebeji", Facility: "Nowhere" }))).toContain("reference_unknown");
  });
});

describe("row-level checks", () => {
  it("requires remarks when Other is chosen", () => {
    expect(codes(one({ Programme: "Other" }))).toContain("remarks_required");
    expect(one({ Programme: "Other", Remarks: "explained" }).disposition).toBe("eligible");
    const funding = ctx({
      ledger: "funding",
      mapping: { transaction_date: "Date", mda: "MDA", programme_area: "Programme", amount: "Amount", funding_source: "Source", reference_no: "Voucher" },
    });
    expect(codes(one({ Programme: "Other" }, funding))).toContain("remarks_required");
  });

  it("blocks formula cells without cached results unless overridden", () => {
    const meta = { missing_cache_headers: ["Amount"] };
    expect(codes(one({}, ctx(), { meta }))).toContain("formula_without_cached_value");
    expect(codes(one({}, ctx(), { meta, overrides: { Amount: "500" } }))).not.toContain("formula_without_cached_value");
  });

  it("warns on hidden rows, future dates and formula amounts", () => {
    const result = one({ Date: "2027-01-01" }, ctx(), { meta: { hidden: true, formula_headers: ["Amount"] } });
    expect(codes(result)).toEqual(expect.arrayContaining(["hidden_row", "date_in_future", "amount_from_formula"]));
    expect(result.disposition).toBe("eligible");
  });

  it("blocks scaled amount columns and bad dates/amounts", () => {
    const scaled = ctx({ mapping: { ...ctx().mapping, amount: "Amount ('000)" } });
    expect(codes(validateBatch([input({}, { raw: { ...BASE, "Amount ('000)": "5" } })], scaled)[0])).toContain("amount_unit_ambiguous");
    expect(codes(one({ Date: "31/31/2026" }, ctx({ options: { date_convention: "dmy", default_mda_id: null } })))).toContain("date_invalid");
    expect(codes(one({ Amount: "abc" }))).toContain("amount_not_numeric");
  });

  it("excludes rows the user excluded", () => {
    expect(one({}, ctx(), { userExcluded: true })).toMatchObject({ disposition: "excluded", proposed: null });
  });
});

describe("value aliases", () => {
  it("applies an answer, reports an inactive answer, and notes declined answers", () => {
    const options = (aliases: Record<string, string | null>) =>
      ctx({ options: { date_convention: null, default_mda_id: null, value_aliases: { programme_area: aliases } } });
    const matched = one({ Programme: "Malria" }, options({ malria: "p1" }));
    expect(matched.proposed).toMatchObject({ programme_area_id: "p1" });
    expect(codes(matched)).toContain("matched_by_answer");
    expect(codes(one({ Programme: "Malria" }, options({ malria: "p-old" })))).toContain("reference_inactive");
    const declined = one({ Programme: "Malria" }, options({ malria: null }));
    expect(declined.issues.find((i) => i.code === "reference_unknown")!.message).toMatch(/leave these rows blocked/);
  });
});

describe("in-file reference conflicts", () => {
  it("blocks every row sharing a reference with different content", () => {
    const results = validateBatch([input({ Voucher: "PV-9", Amount: "100" }), input({ Voucher: "PV-9", Amount: "200" })], ctx());
    expect(results.map((r) => r.disposition)).toEqual(["blocked", "blocked"]);
    expect(results.every((r) => codes(r).includes("reference_conflict_in_file"))).toBe(true);
  });
});
