import { describe, expect, it } from "vitest";
import { createFakeSupabase } from "./supabase-fake";
import { dbError } from "./lib-db-fixtures";
import { loadReportNarratives, upsertReportNarrative } from "@/lib/db/report-narratives";
import { DEFAULT_PUBLISHER, loadReportPublishers } from "@/lib/db/report-publishers";
import {
  createListContact,
  deleteListContact,
  getOwnWhatsAppContact,
  listListContacts,
  listRecentWhatsAppDeliveries,
  listUserContacts,
  removeOwnWhatsAppNumber,
  saveOwnWhatsAppNumber,
  updateListContact,
  type ListContactInput,
} from "@/lib/db/whatsapp-contacts";

describe("db/report-narratives", () => {
  it("loads quarterly narratives keyed by section", async () => {
    const fake = createFakeSupabase();
    fake.queue("report_narratives", {
      data: [
        { section_key: "intro", body: "Hello", edited_by: "u1", updated_at: "2026-10-01" },
        { section_key: "outro", body: "Bye", edited_by: null, updated_at: "2026-10-02" },
      ],
    });
    const map = await loadReportNarratives(fake.client, "cso" as never, 2026, 3);
    expect(map).toEqual({
      intro: { sectionKey: "intro", body: "Hello", editedBy: "u1", updatedAt: "2026-10-01" },
      outro: { sectionKey: "outro", body: "Bye", editedBy: null, updatedAt: "2026-10-02" },
    });
    expect(fake.last("report_narratives").all("eq")).toEqual([
      ["template", "cso"],
      ["fiscal_year", 2026],
      ["quarter", 3],
    ]);
  });

  it("uses IS NULL for annual narratives and tolerates null data", async () => {
    const fake = createFakeSupabase();
    fake.queue("report_narratives", { data: null });
    await expect(loadReportNarratives(fake.client, "cso" as never, 2026, null)).resolves.toEqual({});
    const q = fake.last("report_narratives");
    expect(q.arg("is")).toEqual(["quarter", null]);
    expect(q.all("eq")).toHaveLength(2);
    const bad = createFakeSupabase();
    bad.queue("report_narratives", { error: dbError });
    await expect(loadReportNarratives(bad.client, "cso" as never, 2026, 1)).rejects.toThrow("boom");
  });

  it("upserts stamped with the current user", async () => {
    const fake = createFakeSupabase();
    fake.raw.auth.getUser.mockResolvedValueOnce({ data: { user: { id: "u7" } }, error: null } as never);
    await upsertReportNarrative(fake.client, {
      template: "cso" as never,
      fiscalYear: 2026,
      quarter: 2,
      sectionKey: "intro",
      body: "text",
    });
    const q = fake.last("report_narratives");
    expect(q.arg("upsert")).toEqual([
      { template: "cso", fiscal_year: 2026, quarter: 2, section_key: "intro", body: "text", edited_by: "u7" },
      { onConflict: "template,fiscal_year,quarter,section_key" },
    ]);
  });

  it("upserts with null editor when signed out and surfaces errors", async () => {
    const fake = createFakeSupabase();
    fake.queue("report_narratives", { error: dbError });
    await expect(
      upsertReportNarrative(fake.client, { template: "cso" as never, fiscalYear: 2026, quarter: null, sectionKey: "s", body: "" }),
    ).rejects.toThrow("boom");
    expect((fake.last("report_narratives").payload as { edited_by: unknown }).edited_by).toBeNull();
  });
});

describe("db/report-publishers", () => {
  it("maps active publishers, coercing palette and voice", async () => {
    const fake = createFakeSupabase();
    fake.queue("report_publishers", {
      data: [
        { id: "1", slug: "ibp", name: "IBP", logo_kind: "monogram", palette: { cover: "#000", accent: "#fff" }, voice_preset: "watchdog" },
        { id: "2", slug: "x", name: "X", logo_kind: "img", palette: { cover: 5 }, voice_preset: "commitments" },
        { id: "3", slug: "y", name: "Y", logo_kind: "img", palette: null, voice_preset: "shouty" },
      ],
    });
    const rows = await loadReportPublishers(fake.client);
    expect(rows).toEqual([
      { id: "1", slug: "ibp", name: "IBP", logoKind: "monogram", palette: { cover: "#000", accent: "#fff" }, voicePreset: "watchdog" },
      { id: "2", slug: "x", name: "X", logoKind: "img", palette: { cover: "#12303f", accent: "#7fc5dc" }, voicePreset: "commitments" },
      { id: "3", slug: "y", name: "Y", logoKind: "img", palette: DEFAULT_PUBLISHER.palette, voicePreset: "neutral" },
    ]);
    const q = fake.last("report_publishers");
    expect(q.arg("eq")).toEqual(["active", true]);
    expect(q.arg("order")).toEqual(["slug", { ascending: true }]);
  });

  it("returns [] for null data and throws errors", async () => {
    const fake = createFakeSupabase();
    fake.queue("report_publishers", { data: null });
    await expect(loadReportPublishers(fake.client)).resolves.toEqual([]);
    const bad = createFakeSupabase();
    bad.queue("report_publishers", { error: dbError });
    await expect(loadReportPublishers(bad.client)).rejects.toThrow("boom");
  });
});

describe("db/whatsapp-contacts", () => {
  const C = "whatsapp_contacts";
  const input: ListContactInput = {
    list_role: "commissioner",
    name: "Hon. Commissioner",
    title: null,
    phone_e164: "+2348000000000",
    consent_at: "2026-11-01T00:00:00Z",
    consent_note: null,
    executive_summary: true,
    quarter_published: false,
  };

  it("gets the user's own contact", async () => {
    const fake = createFakeSupabase();
    fake.queue(C, { data: { id: "c1" } });
    await expect(getOwnWhatsAppContact(fake.client, "u1")).resolves.toEqual({ id: "c1" });
    expect(fake.last(C).arg("eq")).toEqual(["user_id", "u1"]);
    await expect(getOwnWhatsAppContact(createFakeSupabase().client, "u1")).resolves.toBeNull();
  });

  it("saves own number with fresh consent and opt-out cleared", async () => {
    const fake = createFakeSupabase();
    await saveOwnWhatsAppNumber(fake.client, "u1", "+2348011111111");
    const [values, opts] = fake.last(C).arg("upsert") as [Record<string, unknown>, unknown];
    expect(values).toMatchObject({
      user_id: "u1",
      phone_e164: "+2348011111111",
      opted_out_at: null,
      opt_out_source: null,
      active: true,
    });
    expect(Number.isNaN(Date.parse(values.consent_at as string))).toBe(false);
    expect(opts).toEqual({ onConflict: "user_id" });
  });

  it("translates the unique phone constraint into a friendly error", async () => {
    const fake = createFakeSupabase();
    fake.queue(C, { error: { message: 'duplicate key value violates unique constraint "whatsapp_contacts_list_phone_key"' } });
    await expect(createListContact(fake.client, input, "admin")).rejects.toThrow("That number is already on the list.");
  });

  it("removes own number and list contacts by key", async () => {
    const fake = createFakeSupabase();
    await removeOwnWhatsAppNumber(fake.client, "u1");
    expect(fake.last(C).op).toBe("delete");
    expect(fake.last(C).arg("eq")).toEqual(["user_id", "u1"]);
    await deleteListContact(fake.client, "c1");
    expect(fake.last(C).arg("eq")).toEqual(["id", "c1"]);
  });

  it("creates and updates list contacts", async () => {
    const fake = createFakeSupabase();
    await createListContact(fake.client, input, "admin");
    expect(fake.last(C).payload).toEqual({ ...input, created_by: "admin" });
    await updateListContact(fake.client, "c1", { active: false });
    expect(fake.last(C).payload).toEqual({ active: false });
    expect(fake.last(C).arg("eq")).toEqual(["id", "c1"]);
  });

  it("lists list contacts and user contacts with role filters", async () => {
    const fake = createFakeSupabase();
    fake.queue(C, { data: [{ id: "c" }] });
    await expect(listListContacts(fake.client)).resolves.toEqual([{ id: "c" }]);
    expect(fake.last(C).arg("not")).toEqual(["list_role", "is", null]);
    expect(fake.last(C).arg("order")).toEqual(["name"]);
    await listUserContacts(fake.client);
    expect(fake.last(C).arg("is")).toEqual(["list_role", null]);
    expect(fake.last(C).arg("select")?.[0]).toContain("profile:profiles!whatsapp_contacts_user_id_fkey");

    const nul = createFakeSupabase();
    nul.queue(C, { data: null });
    await expect(listListContacts(nul.client)).resolves.toEqual([]);
    await expect(listUserContacts(nul.client)).resolves.toEqual([]);
  });

  it("lists recent deliveries with a default limit", async () => {
    const fake = createFakeSupabase();
    fake.queue("whatsapp_delivery_events", { data: null });
    await expect(listRecentWhatsAppDeliveries(fake.client)).resolves.toEqual([]);
    const q = fake.last("whatsapp_delivery_events");
    expect(q.arg("limit")).toEqual([30]);
    expect(q.arg("order")).toEqual(["created_at", { ascending: false }]);
    await listRecentWhatsAppDeliveries(fake.client, 5);
    expect(fake.last("whatsapp_delivery_events").arg("limit")).toEqual([5]);
  });

  it("surfaces other errors verbatim from every operation", async () => {
    const bad = createFakeSupabase();
    bad.queue(C, { error: dbError });
    bad.queue("whatsapp_delivery_events", { error: dbError });
    await expect(getOwnWhatsAppContact(bad.client, "u")).rejects.toThrow("boom");
    await expect(saveOwnWhatsAppNumber(bad.client, "u", "+1")).rejects.toThrow("boom");
    await expect(removeOwnWhatsAppNumber(bad.client, "u")).rejects.toThrow("boom");
    await expect(listListContacts(bad.client)).rejects.toThrow("boom");
    await expect(listUserContacts(bad.client)).rejects.toThrow("boom");
    await expect(updateListContact(bad.client, "c", {})).rejects.toThrow("boom");
    await expect(deleteListContact(bad.client, "c")).rejects.toThrow("boom");
    await expect(listRecentWhatsAppDeliveries(bad.client)).rejects.toThrow("boom");
  });
});
