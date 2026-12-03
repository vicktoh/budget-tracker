import { describe, expect, it } from "vitest";
import { createFakeSupabase } from "./supabase-fake";
import { dbError } from "./lib-db-fixtures";
import {
  listAopActivities,
  listExpenditureCategories,
  listExpenditureItems,
  listFacilities,
  listFundingSources,
  listLgas,
  listMdas,
  listPaymentMethods,
  listProgrammeAreas,
  loadEntryFormReferenceData,
} from "@/lib/db/reference-data";
import {
  createReferenceValue,
  setReferenceActive,
  updateReferenceValue,
} from "@/lib/db/reference-management";
import {
  approveReferenceRequest,
  insertReferenceRequest,
  listReferenceRequests,
  rejectReferenceRequest,
} from "@/lib/db/reference-requests";

const simpleLists = [
  ["mdas", listMdas, "*, mda_types(id, name, slug)"],
  ["programme_areas", listProgrammeAreas, "*"],
  ["funding_sources", listFundingSources, "*"],
  ["expenditure_categories", listExpenditureCategories, "*"],
  ["expenditure_items", listExpenditureItems, "*, expenditure_categories(id, name, slug)"],
  ["payment_methods", listPaymentMethods, "*"],
  ["lgas", listLgas, "*"],
  ["facilities", listFacilities, "*, lgas(id, name)"],
] as const;

describe("db/reference-data", () => {
  describe.each(simpleLists)("%s", (table, list, select) => {
    it("returns active rows ordered by name by default", async () => {
      const fake = createFakeSupabase();
      fake.queue(table, { data: [{ id: "1", name: "A" }] });
      await expect(list(fake.client)).resolves.toEqual([{ id: "1", name: "A" }]);
      const q = fake.last(table);
      expect(q.arg("select")).toEqual([select]);
      expect(q.arg("order")).toEqual(["name", { ascending: true }]);
      expect(q.all("eq")).toEqual([["active", true]]);
    });

    it("includes inactive rows on request and handles null/error", async () => {
      const fake = createFakeSupabase();
      fake.queue(table, { data: null });
      await expect(list(fake.client, { includeInactive: true })).resolves.toEqual([]);
      expect(fake.last(table).all("eq")).toEqual([]);
      const bad = createFakeSupabase();
      bad.queue(table, { error: dbError });
      await expect(list(bad.client)).rejects.toThrow(new Error("boom"));
    });
  });

  it("filters expenditure items by category and facilities by LGA", async () => {
    const fake = createFakeSupabase();
    await listExpenditureItems(fake.client, { categoryId: "c1" });
    expect(fake.last("expenditure_items").all("eq")).toEqual([
      ["active", true],
      ["expenditure_category_id", "c1"],
    ]);
    await listFacilities(fake.client, { lgaId: "l1", includeInactive: true });
    expect(fake.last("facilities").all("eq")).toEqual([["lga_id", "l1"]]);
  });

  it("scopes AOP activities to MDA and fiscal year", async () => {
    const fake = createFakeSupabase();
    fake.queue("aop_activities", { data: [{ id: "a" }] });
    await expect(listAopActivities(fake.client, { mdaId: "m1", fiscalYear: 2026 })).resolves.toEqual([{ id: "a" }]);
    const q = fake.last("aop_activities");
    expect(q.all("eq")).toEqual([
      ["mda_id", "m1"],
      ["fiscal_year", 2026],
      ["active", true],
    ]);
    expect(q.arg("order")).toEqual(["activity_code", { ascending: true }]);
    await listAopActivities(fake.client, { mdaId: "m1", fiscalYear: 2026, includeInactive: true });
    expect(fake.last("aop_activities").all("eq")).toHaveLength(2);
  });

  it("loads every entry form dropdown in one snapshot", async () => {
    const fake = createFakeSupabase();
    for (const [table] of simpleLists) fake.queue(table, { data: [{ id: table }] });
    const data = await loadEntryFormReferenceData(fake.client);
    expect(data).toEqual({
      mdas: [{ id: "mdas" }],
      programmeAreas: [{ id: "programme_areas" }],
      fundingSources: [{ id: "funding_sources" }],
      expenditureCategories: [{ id: "expenditure_categories" }],
      expenditureItems: [{ id: "expenditure_items" }],
      paymentMethods: [{ id: "payment_methods" }],
      lgas: [{ id: "lgas" }],
      facilities: [{ id: "facilities" }],
    });
    expect(fake.queries).toHaveLength(8);
  });

  it("fails the snapshot if any list fails", async () => {
    const fake = createFakeSupabase();
    fake.queue("lgas", { error: { message: "lgas down" } });
    await expect(loadEntryFormReferenceData(fake.client)).rejects.toThrow("lgas down");
  });
});

describe("db/reference-management", () => {
  const values = {
    name: "Thing",
    slug: "thing",
    code: "TH",
    abbreviation: undefined,
    mda_type_id: undefined,
    expenditure_category_id: undefined,
    lga_id: "lga-1",
    facility_type: "primary_health_centre",
  };

  it.each([
    ["mda", "mdas", { name: "Thing", code: "TH", abbreviation: null, mda_type_id: null }],
    ["expenditure_item", "expenditure_items", { name: "Thing", slug: "thing", expenditure_category_id: null }],
    ["facility", "facilities", { name: "Thing", lga_id: "lga-1", facility_type: "primary_health_centre" }],
    ["lga", "lgas", { name: "Thing" }],
    ["funding_source", "funding_sources", { name: "Thing", slug: "thing" }],
  ] as const)("creates %s with kind-specific columns", async (kind, table, expected) => {
    const fake = createFakeSupabase();
    fake.queue(table, { data: { id: "new-id" } });
    await expect(createReferenceValue(fake.client, kind, values)).resolves.toEqual({ id: "new-id" });
    const q = fake.last(table);
    expect(q.payload).toEqual(expected);
    expect(q.arg("select")).toEqual(["id"]);
  });

  it.each([
    ["mda", "mdas", { name: "Thing", code: "TH", abbreviation: null, mda_type_id: null }],
    ["expenditure_item", "expenditure_items", { name: "Thing", expenditure_category_id: null }],
    ["facility", "facilities", { name: "Thing", lga_id: "lga-1", facility_type: "primary_health_centre" }],
    ["payment_method", "payment_methods", { name: "Thing" }],
  ] as const)("updates %s without touching slugs", async (kind, table, expected) => {
    const fake = createFakeSupabase();
    await updateReferenceValue(fake.client, kind, "id-1", values);
    const q = fake.last(table);
    expect(q.op).toBe("update");
    expect(q.payload).toEqual(expected);
    expect(q.arg("eq")).toEqual(["id", "id-1"]);
  });

  it("create surfaces db error codes and empty results", async () => {
    const bad = createFakeSupabase();
    bad.queue("lgas", { error: { message: "duplicate", code: "23505" } });
    await expect(createReferenceValue(bad.client, "lga", values)).rejects.toMatchObject({
      message: "duplicate",
      code: "23505",
    });
    await expect(createReferenceValue(createFakeSupabase().client, "lga", values)).rejects.toThrow(
      "Failed to create value.",
    );
  });

  it("update and toggle surface errors with code", async () => {
    const bad = createFakeSupabase();
    bad.queue("mda_types", { error: dbError });
    await expect(updateReferenceValue(bad.client, "mda_type", "x", values)).rejects.toMatchObject({ code: "42501" });
    await expect(setReferenceActive(bad.client, "mda_type", "x", false)).rejects.toMatchObject({ message: "boom" });
  });

  it("toggles active on the kind's table", async () => {
    const fake = createFakeSupabase();
    await setReferenceActive(fake.client, "payment_method", "pm-1", false);
    const q = fake.last("payment_methods");
    expect(q.payload).toEqual({ active: false });
    expect(q.arg("eq")).toEqual(["id", "pm-1"]);
  });
});

describe("db/reference-requests", () => {
  const T = "reference_value_requests";

  it("lists requests with status and ownership filters", async () => {
    const fake = createFakeSupabase();
    fake.queue(T, { data: [{ id: "r1" }] });
    await expect(
      listReferenceRequests(fake.client, { status: "pending", mineOnly: true, userId: "u1" }),
    ).resolves.toEqual([{ id: "r1" }]);
    const q = fake.last(T);
    expect(q.arg("select")?.[0]).toContain("requester:profiles!reference_value_requests_requested_by_fkey");
    expect(q.all("eq")).toEqual([
      ["status", "pending"],
      ["requested_by", "u1"],
    ]);

    await listReferenceRequests(fake.client, { status: "all", mineOnly: true });
    expect(fake.last(T).all("eq")).toEqual([]);

    const nul = createFakeSupabase();
    nul.queue(T, { data: null });
    await expect(listReferenceRequests(nul.client)).resolves.toEqual([]);
    const bad = createFakeSupabase();
    bad.queue(T, { error: dbError });
    await expect(listReferenceRequests(bad.client)).rejects.toEqual(dbError);
  });

  it("inserts a request and returns its id", async () => {
    const fake = createFakeSupabase();
    fake.queue(T, { data: { id: "r9" } });
    const id = await insertReferenceRequest(fake.client, {
      requestedBy: "u1",
      values: {
        reference_type: "facility",
        requested_label: "New PHC",
        description: null,
        related_mda_id: null,
        related_lga_id: "lga-1",
        related_category_id: null,
      } as never,
    });
    expect(id).toBe("r9");
    expect(fake.last(T).payload).toEqual({
      reference_type: "facility",
      requested_label: "New PHC",
      description: null,
      related_mda_id: null,
      related_lga_id: "lga-1",
      related_category_id: null,
      requested_by: "u1",
    });
  });

  it("insert throws db error message or fallback", async () => {
    const bad = createFakeSupabase();
    bad.queue(T, { error: dbError });
    const args = { requestedBy: "u", values: {} as never };
    await expect(insertReferenceRequest(bad.client, args)).rejects.toThrow("boom");
    await expect(insertReferenceRequest(createFakeSupabase().client, args)).rejects.toThrow(
      "Failed to submit request.",
    );
  });

  it("approves using an existing reference value", async () => {
    const fake = createFakeSupabase();
    const out = await approveReferenceRequest(fake.client, "r1", {
      kind: "use_existing",
      reviewerId: "admin",
      resolvedReferenceId: "ref-1",
    });
    expect(out).toEqual({ resolvedReferenceId: "ref-1" });
    expect(fake.queries).toHaveLength(1);
    const q = fake.last(T);
    expect(q.payload).toMatchObject({
      status: "approved",
      resolved_reference_id: "ref-1",
      reviewed_by: "admin",
      review_comment: null,
    });
    expect(q.arg("eq")).toEqual(["id", "r1"]);
  });

  it("approves by creating a new facility with a derived slug", async () => {
    const fake = createFakeSupabase();
    fake.queue("facilities", { data: { id: "fac-new" } });
    const out = await approveReferenceRequest(fake.client, "r2", {
      kind: "create_new",
      reviewerId: "admin",
      referenceKind: "facility",
      label: "  Gwale PHC (New) ",
      relatedLgaId: "lga-1",
      reviewComment: "ok",
    });
    expect(out).toEqual({ resolvedReferenceId: "fac-new" });
    expect(fake.last("facilities").payload).toEqual({
      name: "  Gwale PHC (New) ",
      lga_id: "lga-1",
      facility_type: "primary_health_centre",
    });
    expect(fake.last(T).payload).toMatchObject({ resolved_reference_id: "fac-new", review_comment: "ok" });
  });

  it("derives a truncated upper-case code for new MDAs and slugs for other kinds", async () => {
    const fake = createFakeSupabase();
    fake.queue("mdas", { data: { id: "mda-new" } });
    fake.queue("payment_methods", { data: { id: "pm-new" } });
    await approveReferenceRequest(fake.client, "r3", {
      kind: "create_new",
      reviewerId: "admin",
      referenceKind: "mda",
      label: "Hospitals management board",
    });
    expect(fake.last("mdas").payload).toMatchObject({ code: "HOSPITALS MA" });
    await approveReferenceRequest(fake.client, "r4", {
      kind: "create_new",
      reviewerId: "admin",
      referenceKind: "payment_method",
      label: "--Mobile Money!!",
    });
    expect(fake.last("payment_methods").payload).toEqual({ name: "--Mobile Money!!", slug: "mobile-money" });
  });

  it("does not approve when creating the reference value fails", async () => {
    const fake = createFakeSupabase();
    fake.queue("lgas", { error: dbError });
    await expect(
      approveReferenceRequest(fake.client, "r5", { kind: "create_new", reviewerId: "a", referenceKind: "lga", label: "X" }),
    ).rejects.toThrow("boom");
    expect(fake.on(T)).toHaveLength(0);
  });

  it("approve throws when the request update fails", async () => {
    const bad = createFakeSupabase();
    bad.queue(T, { error: dbError });
    await expect(
      approveReferenceRequest(bad.client, "r", { kind: "use_existing", reviewerId: "a", resolvedReferenceId: "x" }),
    ).rejects.toThrow("boom");
  });

  it("rejects with a review comment", async () => {
    const fake = createFakeSupabase();
    await rejectReferenceRequest(fake.client, "r1", { reviewerId: "admin", reviewComment: "duplicate" });
    const q = fake.last(T);
    expect(q.payload).toMatchObject({ status: "rejected", reviewed_by: "admin", review_comment: "duplicate" });
    expect(typeof (q.payload as { reviewed_at: string }).reviewed_at).toBe("string");
    const bad = createFakeSupabase();
    bad.queue(T, { error: dbError });
    await expect(rejectReferenceRequest(bad.client, "r1", { reviewerId: "a", reviewComment: "c" })).rejects.toThrow(
      "boom",
    );
  });
});
