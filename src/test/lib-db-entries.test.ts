import { describe, expect, it } from "vitest";
import { createFakeSupabase } from "./supabase-fake";
import { dbError, expenditureValues, fundingValues } from "./lib-db-fixtures";
import {
  amendPublishedExpenditureEntry,
  amendPublishedFundingEntry,
  correctUnpublishedExpenditureEntry,
  correctUnpublishedFundingEntry,
  getLatestBirPublication,
  isPublishedPeriod,
  listBirAmendments,
  listBirPublications,
  normaliseFiscalPeriods,
  publishBirQuarter,
  transactionPeriod,
} from "@/lib/db/bir-publications";
import {
  evaluateExpenditureFundingWarnings,
  listEntryDataQualityWarnings,
} from "@/lib/db/data-quality-warnings";
import {
  insertEntryComment,
  listEntryAttachments,
  listEntryAuditEvents,
  listEntryComments,
} from "@/lib/db/entries";
import { loadProfileForUser } from "@/lib/db/memberships";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  getNotificationPreferences,
  saveNotificationPreferences,
} from "@/lib/db/notification-preferences";
import {
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  notificationEntryHref,
} from "@/lib/db/notifications";
import type { BirPublication } from "@/lib/db/types";
import type { NotificationRow } from "@/lib/db/notifications";

const PUB_TABLE = "budget_implementation_report_publications";

describe("db/bir-publications", () => {
  it("lists publications newest first, optionally filtered by year", async () => {
    const fake = createFakeSupabase();
    fake.queue(PUB_TABLE, { data: [{ id: "p1" }] });
    await expect(listBirPublications(fake.client, 2026)).resolves.toEqual([{ id: "p1" }]);
    const q = fake.last(PUB_TABLE);
    expect(q.arg("select")?.[0]).toContain("publisher:profiles!");
    expect(q.all("order")).toEqual([
      ["fiscal_year", { ascending: false }],
      ["quarter", { ascending: false }],
      ["version", { ascending: false }],
    ]);
    expect(q.all("eq")).toEqual([["fiscal_year", 2026]]);

    await listBirPublications(fake.client);
    expect(fake.last(PUB_TABLE).all("eq")).toEqual([]);
  });

  it("returns [] on null data and throws on error", async () => {
    const fake = createFakeSupabase();
    fake.queue(PUB_TABLE, { data: null });
    await expect(listBirPublications(fake.client)).resolves.toEqual([]);
    const bad = createFakeSupabase();
    bad.queue(PUB_TABLE, { error: dbError });
    await expect(listBirPublications(bad.client)).rejects.toEqual(dbError);
  });

  it("gets the latest publication for a period", async () => {
    const fake = createFakeSupabase();
    fake.queue(PUB_TABLE, { data: { id: "p9", version: 3 } });
    const row = await getLatestBirPublication(fake.client, { fiscalYear: 2026, quarter: 2 });
    expect(row).toEqual({ id: "p9", version: 3 });
    const q = fake.last(PUB_TABLE);
    expect(q.all("eq")).toEqual([
      ["fiscal_year", 2026],
      ["quarter", 2],
    ]);
    expect(q.arg("limit")).toEqual([1]);
    expect(q.terminal).toBe("maybeSingle");

    const none = createFakeSupabase();
    await expect(getLatestBirPublication(none.client, { fiscalYear: 2026, quarter: 1 })).resolves.toBeNull();
    const bad = createFakeSupabase();
    bad.queue(PUB_TABLE, { error: dbError });
    await expect(getLatestBirPublication(bad.client, { fiscalYear: 2026, quarter: 1 })).rejects.toEqual(dbError);
  });

  it("publishes a quarter via rpc and rejects empty or failed responses", async () => {
    const fake = createFakeSupabase();
    fake.queue("rpc:publish_budget_implementation_report", { data: { id: "pub" } });
    await expect(publishBirQuarter(fake.client, 2026, 3)).resolves.toEqual({ id: "pub" });
    expect(fake.raw.rpc).toHaveBeenCalledWith("publish_budget_implementation_report", {
      p_fiscal_year: 2026,
      p_quarter: 3,
    });

    const empty = createFakeSupabase();
    empty.queue("rpc:publish_budget_implementation_report", { data: null });
    await expect(publishBirQuarter(empty.client, 2026, 3)).rejects.toThrow("no metadata");

    const bad = createFakeSupabase();
    bad.queue("rpc:publish_budget_implementation_report", { error: dbError });
    await expect(publishBirQuarter(bad.client, 2026, 3)).rejects.toEqual(dbError);
  });

  it("lists amendments for an entry", async () => {
    const fake = createFakeSupabase();
    fake.queue("budget_implementation_report_amendments", { data: [{ id: "a" }] });
    await expect(listBirAmendments(fake.client, "funding_entry", "e1")).resolves.toEqual([{ id: "a" }]);
    const q = fake.last("budget_implementation_report_amendments");
    expect(q.all("eq")).toEqual([
      ["entry_type", "funding_entry"],
      ["entry_id", "e1"],
    ]);
    expect(q.arg("order")).toEqual(["amended_at", { ascending: false }]);

    const nul = createFakeSupabase();
    nul.queue("budget_implementation_report_amendments", { data: null });
    await expect(listBirAmendments(nul.client, "funding_entry", "e1")).resolves.toEqual([]);
    const bad = createFakeSupabase();
    bad.queue("budget_implementation_report_amendments", { error: dbError });
    await expect(listBirAmendments(bad.client, "expenditure_entry", "e1")).rejects.toEqual(dbError);
  });

  it("corrects unpublished funding entries with the full arg map", async () => {
    const fake = createFakeSupabase();
    await correctUnpublishedFundingEntry(fake.client, "e1", "typo", fundingValues);
    expect(fake.raw.rpc).toHaveBeenCalledWith("correct_unpublished_funding_entry", {
      p_id: "e1",
      p_reason: "typo",
      p_transaction_date: "2026-08-15",
      p_mda_id: "mda-1",
      p_programme_area_id: "pa-1",
      p_funding_source_id: "fs-1",
      p_amount: 1500,
      p_reference_no: "REF-1",
      p_remarks: "note",
    });
    const bad = createFakeSupabase();
    bad.queue("rpc:correct_unpublished_funding_entry", { error: dbError });
    await expect(correctUnpublishedFundingEntry(bad.client, "e1", "r", fundingValues)).rejects.toEqual(dbError);
  });

  it("corrects unpublished expenditure entries including allocations", async () => {
    const fake = createFakeSupabase();
    await correctUnpublishedExpenditureEntry(fake.client, "e2", "fix", expenditureValues);
    const args = fake.last("correct_unpublished_expenditure_entry").payload as Record<string, unknown>;
    expect(args).toMatchObject({
      p_id: "e2",
      p_reason: "fix",
      p_expenditure_category_id: "cat-1",
      p_expenditure_item_id: "item-1",
      p_aop_activity_id: null,
      p_is_phc: true,
      p_lga_id: "lga-1",
      p_facility_id: "fac-1",
      p_voucher_ref_no: "PV-1",
      p_payment_method_id: "pm-1",
      p_allocations: [
        { funding_source_id: "fs-1", amount: 600 },
        { funding_source_id: "fs-2", amount: 300 },
      ],
    });
    const bad = createFakeSupabase();
    bad.queue("rpc:correct_unpublished_expenditure_entry", { error: dbError });
    await expect(
      correctUnpublishedExpenditureEntry(bad.client, "e1", "r", expenditureValues),
    ).rejects.toEqual(dbError);
  });

  it.each([
    ["amend_published_funding_entry", () => amendPublishedFundingEntry, fundingValues],
    ["amend_published_expenditure_entry", () => amendPublishedExpenditureEntry, expenditureValues],
  ] as const)("%s returns publication metadata or throws", async (fn, getFn, values) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const amend = getFn() as any;
    const fake = createFakeSupabase();
    fake.queue(`rpc:${fn}`, { data: { id: "pub2", version: 2 } });
    await expect(amend(fake.client, "e1", "reason", values)).resolves.toEqual({ id: "pub2", version: 2 });
    expect((fake.last(fn).payload as Record<string, unknown>).p_reason).toBe("reason");

    const empty = createFakeSupabase();
    empty.queue(`rpc:${fn}`, { data: null });
    await expect(amend(empty.client, "e1", "r", values)).rejects.toThrow("no publication metadata");
    const bad = createFakeSupabase();
    bad.queue(`rpc:${fn}`, { error: dbError });
    await expect(amend(bad.client, "e1", "r", values)).rejects.toEqual(dbError);
  });

  it("derives fiscal periods from transaction dates", () => {
    expect(transactionPeriod("2026-01-01")).toEqual({ fiscalYear: 2026, quarter: 1 });
    expect(transactionPeriod("2026-03-31")).toEqual({ fiscalYear: 2026, quarter: 1 });
    expect(transactionPeriod("2026-04-01")).toEqual({ fiscalYear: 2026, quarter: 2 });
    expect(transactionPeriod("2026-12-31")).toEqual({ fiscalYear: 2026, quarter: 4 });
    const pubs = [{ fiscal_year: 2026, quarter: 3 }] as BirPublication[];
    expect(isPublishedPeriod(pubs, "2026-09-30")).toBe(true);
    expect(isPublishedPeriod(pubs, "2026-10-01")).toBe(false);
    expect(isPublishedPeriod([], "2026-09-30")).toBe(false);
  });

  it("normalises persisted fiscal periods defensively", () => {
    expect(normaliseFiscalPeriods(undefined)).toEqual([]);
    expect(normaliseFiscalPeriods("x")).toEqual([]);
    expect(
      normaliseFiscalPeriods([
        { fiscalYear: 2026, quarter: 1 },
        { fiscalYear: 2026.5, quarter: 1 },
        { fiscalYear: 2026, quarter: 5 },
        null,
        "q",
        { fiscalYear: 2025, quarter: 4 },
      ]),
    ).toEqual([
      { fiscalYear: 2026, quarter: 1 },
      { fiscalYear: 2025, quarter: 4 },
    ]);
  });
});

describe("db/data-quality-warnings", () => {
  it("lists unresolved warnings excluding the disabled over-allocation code", async () => {
    const fake = createFakeSupabase();
    fake.queue("entry_data_quality_warnings", { data: [{ id: "w1" }] });
    await expect(listEntryDataQualityWarnings(fake.client, "expenditure_entry", "e1")).resolves.toEqual([
      { id: "w1" },
    ]);
    const q = fake.last("entry_data_quality_warnings");
    expect(q.all("eq")).toEqual([
      ["entry_type", "expenditure_entry"],
      ["entry_id", "e1"],
    ]);
    expect(q.arg("neq")).toEqual(["warning_code", "funding_source_over_allocated"]);
    expect(q.arg("is")).toEqual(["resolved_at", null]);
    expect(q.arg("order")).toEqual(["created_at", { ascending: true }]);

    const nul = createFakeSupabase();
    nul.queue("entry_data_quality_warnings", { data: null });
    await expect(listEntryDataQualityWarnings(nul.client, "funding_entry", "e1")).resolves.toEqual([]);
    const bad = createFakeSupabase();
    bad.queue("entry_data_quality_warnings", { error: dbError });
    await expect(listEntryDataQualityWarnings(bad.client, "funding_entry", "e1")).rejects.toEqual(dbError);
  });

  it("evaluates funding warnings via rpc", async () => {
    const fake = createFakeSupabase();
    fake.queue("rpc:evaluate_expenditure_funding_warnings", { data: [{ funding_source_id: "fs-1" }] });
    const out = await evaluateExpenditureFundingWarnings(fake.client, { values: expenditureValues });
    expect(out).toEqual([{ funding_source_id: "fs-1" }]);
    expect(fake.raw.rpc).toHaveBeenCalledWith("evaluate_expenditure_funding_warnings", {
      p_mda_id: "mda-1",
      p_fiscal_year: 2026,
      p_programme_area_id: "pa-1",
      p_allocations: [
        { funding_source_id: "fs-1", amount: 600 },
        { funding_source_id: "fs-2", amount: 300 },
      ],
      p_exclude_expenditure_entry_id: null,
    });

    const nul = createFakeSupabase();
    nul.queue("rpc:evaluate_expenditure_funding_warnings", { data: null });
    await expect(
      evaluateExpenditureFundingWarnings(nul.client, { values: expenditureValues, excludeExpenditureEntryId: "x" }),
    ).resolves.toEqual([]);
    expect((nul.last().payload as Record<string, unknown>).p_exclude_expenditure_entry_id).toBe("x");

    const bad = createFakeSupabase();
    bad.queue("rpc:evaluate_expenditure_funding_warnings", { error: dbError });
    await expect(evaluateExpenditureFundingWarnings(bad.client, { values: expenditureValues })).rejects.toEqual(
      dbError,
    );
  });
});

describe("db/entries", () => {
  it.each([
    ["entry_comments", listEntryComments],
    ["entry_attachments", listEntryAttachments],
  ] as const)("%s list filters by entry and orders oldest first", async (table, fn) => {
    const fake = createFakeSupabase();
    fake.queue(table, { data: [{ id: "1" }] });
    await expect(fn(fake.client, "funding_entry", "e1")).resolves.toEqual([{ id: "1" }]);
    const q = fake.last(table);
    expect(q.arg("select")).toEqual(["*"]);
    expect(q.all("eq")).toEqual([
      ["entry_type", "funding_entry"],
      ["entry_id", "e1"],
    ]);
    expect(q.arg("order")).toEqual(["created_at", { ascending: true }]);

    const nul = createFakeSupabase();
    nul.queue(table, { data: null });
    await expect(fn(nul.client, "funding_entry", "e1")).resolves.toEqual([]);
    const bad = createFakeSupabase();
    bad.queue(table, { error: dbError });
    await expect(fn(bad.client, "funding_entry", "e1")).rejects.toEqual(dbError);
  });

  it("maps entry type to audit entity type", async () => {
    const fake = createFakeSupabase();
    fake.queue("entry_audit_events", { data: [{ id: "ev" }] });
    await listEntryAuditEvents(fake.client, "funding_entry", "e1");
    expect(fake.last("entry_audit_events").all("eq")).toEqual([
      ["entity_type", "funding_entries"],
      ["entity_id", "e1"],
    ]);
    const nul = createFakeSupabase();
    nul.queue("entry_audit_events", { data: null });
    await expect(listEntryAuditEvents(nul.client, "expenditure_entry", "e2")).resolves.toEqual([]);
    expect(nul.last("entry_audit_events").all("eq")[0]).toEqual(["entity_type", "expenditure_entries"]);
    expect(nul.last("entry_audit_events").arg("select")?.[0]).toContain("actor:profiles!");

    const bad = createFakeSupabase();
    bad.queue("entry_audit_events", { error: dbError });
    await expect(listEntryAuditEvents(bad.client, "funding_entry", "e1")).rejects.toEqual(dbError);
  });

  it("inserts comments defaulting to general type", async () => {
    const fake = createFakeSupabase();
    await insertEntryComment(fake.client, {
      entryType: "expenditure_entry",
      entryId: "e1",
      body: "hello",
      authorId: "u1",
    });
    expect(fake.last("entry_comments").payload).toEqual({
      entry_type: "expenditure_entry",
      entry_id: "e1",
      body: "hello",
      comment_type: "general",
      author_id: "u1",
    });
    await insertEntryComment(fake.client, {
      entryType: "expenditure_entry",
      entryId: "e1",
      body: "why?",
      commentType: "clarification",
      authorId: "u1",
    });
    expect((fake.last("entry_comments").payload as Record<string, unknown>).comment_type).toBe("clarification");

    const bad = createFakeSupabase();
    bad.queue("entry_comments", { error: dbError });
    await expect(
      insertEntryComment(bad.client, { entryType: "funding_entry", entryId: "e", body: "b", authorId: "u" }),
    ).rejects.toEqual(dbError);
  });
});

describe("db/memberships", () => {
  const user = { id: "u1", email: "ada@example.gov.ng" } as never;

  it("loads profile, memberships and facility assignments, flattening relation arrays", async () => {
    const fake = createFakeSupabase();
    fake.queue("profiles", { data: { id: "u1", full_name: "Ada", role: "admin" } });
    fake.queue("user_mda_memberships", {
      data: [
        { id: "m1", mda_id: "mda-1", membership_role: "editor", mdas: [{ id: "mda-1", name: "SMOH", abbreviation: "SMOH" }] },
        { id: "m2", mda_id: "mda-2", membership_role: "viewer", mdas: { id: "mda-2", name: "X", abbreviation: null } },
        { id: "m3", mda_id: "mda-3", membership_role: "viewer", mdas: [] },
        { id: "m4", mda_id: "mda-4", membership_role: "viewer", mdas: null, extra: "dropped" },
      ],
    });
    fake.queue("user_facility_assignments", {
      data: [
        { id: "f1", facility_id: "fac-1", mda_id: "mda-1", facilities: [{ id: "fac-1" }], mdas: { id: "mda-1" } },
        { id: "f2", facility_id: "fac-2", mda_id: "mda-1", facilities: null, mdas: [] },
      ],
    });

    const profile = await loadProfileForUser(fake.client, user);
    expect(profile).toEqual({
      id: "u1",
      full_name: "Ada",
      role: "admin",
      memberships: [
        { id: "m1", mda_id: "mda-1", membership_role: "editor", mdas: { id: "mda-1", name: "SMOH", abbreviation: "SMOH" } },
        { id: "m2", mda_id: "mda-2", membership_role: "viewer", mdas: { id: "mda-2", name: "X", abbreviation: null } },
        { id: "m3", mda_id: "mda-3", membership_role: "viewer", mdas: null },
        { id: "m4", mda_id: "mda-4", membership_role: "viewer", mdas: null },
      ],
      facilityAssignments: [
        { id: "f1", facility_id: "fac-1", mda_id: "mda-1", facilities: { id: "fac-1" }, mdas: { id: "mda-1" } },
        { id: "f2", facility_id: "fac-2", mda_id: "mda-1", facilities: null, mdas: null },
      ],
    });
    for (const table of ["profiles", "user_mda_memberships", "user_facility_assignments"]) {
      const eqs = fake.last(table).all("eq");
      expect(eqs[0]?.[1]).toBe("u1");
    }
    expect(fake.last("profiles").terminal).toBe("maybeSingle");
  });

  it("falls back to email prefix and mda_user role when profile row is missing", async () => {
    const fake = createFakeSupabase();
    fake.queue("user_mda_memberships", { data: null });
    fake.queue("user_facility_assignments", { data: null });
    const profile = await loadProfileForUser(fake.client, user);
    expect(profile).toEqual({ id: "u1", full_name: "ada", role: "mda_user", memberships: [], facilityAssignments: [] });

    const noEmail = await loadProfileForUser(createFakeSupabase().client, { id: "u2" } as never);
    expect(noEmail.full_name).toBe("Kano finance user");
  });
});

describe("db/notification-preferences", () => {
  it("returns stored preferences or the all-on default", async () => {
    const fake = createFakeSupabase();
    const stored = { ...DEFAULT_NOTIFICATION_PREFERENCES, entry_comment_emails: false };
    fake.queue("notification_preferences", { data: stored });
    await expect(getNotificationPreferences(fake.client, "u1")).resolves.toEqual(stored);
    const q = fake.last("notification_preferences");
    expect(q.arg("eq")).toEqual(["user_id", "u1"]);
    expect(q.arg("select")?.[0]).toContain("whatsapp_quarter_published");

    await expect(getNotificationPreferences(createFakeSupabase().client, "u1")).resolves.toBe(
      DEFAULT_NOTIFICATION_PREFERENCES,
    );
    expect(Object.values(DEFAULT_NOTIFICATION_PREFERENCES).every(Boolean)).toBe(true);

    const bad = createFakeSupabase();
    bad.queue("notification_preferences", { error: dbError });
    await expect(getNotificationPreferences(bad.client, "u1")).rejects.toEqual(dbError);
  });

  it("upserts preferences keyed by user_id", async () => {
    const fake = createFakeSupabase();
    await saveNotificationPreferences(fake.client, "u1", DEFAULT_NOTIFICATION_PREFERENCES);
    const q = fake.last("notification_preferences");
    expect(q.op).toBe("upsert");
    expect(q.arg("upsert")).toEqual([{ user_id: "u1", ...DEFAULT_NOTIFICATION_PREFERENCES }, { onConflict: "user_id" }]);

    const bad = createFakeSupabase();
    bad.queue("notification_preferences", { error: dbError });
    await expect(saveNotificationPreferences(bad.client, "u1", DEFAULT_NOTIFICATION_PREFERENCES)).rejects.toEqual(
      dbError,
    );
  });
});

describe("db/notifications", () => {
  it("lists a recipient's notifications with default and custom limits", async () => {
    const fake = createFakeSupabase();
    fake.queue("notifications", { data: [{ id: "n1" }] });
    await expect(listNotifications(fake.client, "u1")).resolves.toEqual([{ id: "n1" }]);
    expect(fake.last("notifications").arg("limit")).toEqual([50]);
    expect(fake.last("notifications").arg("eq")).toEqual(["recipient_id", "u1"]);
    await listNotifications(fake.client, "u1", 5);
    expect(fake.last("notifications").arg("limit")).toEqual([5]);

    const bad = createFakeSupabase();
    bad.queue("notifications", { error: dbError });
    await expect(listNotifications(bad.client, "u1")).rejects.toEqual(dbError);
  });

  it("marks one notification read scoped to recipient", async () => {
    const fake = createFakeSupabase();
    await markNotificationRead(fake.client, "u1", "n1");
    const q = fake.last("notifications");
    expect(q.op).toBe("update");
    expect(typeof (q.payload as { read_at: string }).read_at).toBe("string");
    expect(q.all("eq")).toEqual([
      ["id", "n1"],
      ["recipient_id", "u1"],
    ]);
    const bad = createFakeSupabase();
    bad.queue("notifications", { error: dbError });
    await expect(markNotificationRead(bad.client, "u1", "n1")).rejects.toEqual(dbError);
  });

  it("marks all unread notifications read", async () => {
    const fake = createFakeSupabase();
    await markAllNotificationsRead(fake.client, "u1");
    const q = fake.last("notifications");
    expect(q.arg("eq")).toEqual(["recipient_id", "u1"]);
    expect(q.arg("is")).toEqual(["read_at", null]);
    const bad = createFakeSupabase();
    bad.queue("notifications", { error: dbError });
    await expect(markAllNotificationsRead(bad.client, "u1")).rejects.toEqual(dbError);
  });

  it("builds entry hrefs by entity type", () => {
    const n = (entity_type: string | null, entity_id: string | null) =>
      ({ entity_type, entity_id }) as unknown as NotificationRow;
    expect(notificationEntryHref(n("funding_entry", "a"))).toBe("/entries/funding/a");
    expect(notificationEntryHref(n("expenditure_entry", "b"))).toBe("/entries/expenditure/b");
    expect(notificationEntryHref(n("other", "c"))).toBeNull();
    expect(notificationEntryHref(n("funding_entry", null))).toBeNull();
  });
});
