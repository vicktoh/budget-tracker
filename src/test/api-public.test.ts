// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { PublicDataset, PublicFigure, PublicReport } from "@/lib/public/types";
import { createFakeSupabase, type FakeSupabase } from "./api-fake-supabase";

const mocks = vi.hoisted(() => ({
  createServiceClient: vi.fn(),
  createClient: vi.fn(),
  loadPublicDataset: vi.fn(),
  revalidateTag: vi.fn(),
}));

vi.mock("@/lib/server/auth", () => ({
  createServiceClient: mocks.createServiceClient,
  requireAuthenticatedUser: vi.fn(),
}));
vi.mock("@supabase/supabase-js", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/public/dataset", () => ({
  PUBLIC_DATASET_TAG: "public-dataset",
  loadPublicDataset: mocks.loadPublicDataset,
}));
vi.mock("next/cache", () => ({ revalidateTag: mocks.revalidateTag }));

import { GET as getDataset } from "../../app/api/public/dataset/route";
import { POST as birWatch } from "../../app/api/public/bir-watch/route";
import { POST as revalidate } from "../../app/api/public/revalidate/route";

const SECRET = "cron-secret-for-tests";
let fake: FakeSupabase;

function cronPost(path: string, headers: Record<string, string> = { "x-cron-secret": SECRET }) {
  return new Request(`https://app.example.test${path}`, { method: "POST", headers });
}

beforeEach(() => {
  vi.clearAllMocks();
  fake = createFakeSupabase();
  mocks.createServiceClient.mockReturnValue(fake.client);
  mocks.createClient.mockReturnValue(fake.client);
  vi.stubEnv("NOTIFICATIONS_CRON_SECRET", SECRET);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// /api/public/dataset
// ---------------------------------------------------------------------------

function report(overrides: Partial<PublicReport>): PublicReport {
  return {
    id: "r1",
    slug: "2026-Q3",
    fiscal_year: 2026,
    quarter: 3,
    full_year_only: false,
    title: "Kano State 2026 Q3 Budget Performance Report",
    source_url: "https://budget.kn.gov.ng/q3.pdf",
    source_note: null,
    storage_path: null,
    sha256: null,
    file_bytes: null,
    page_count: null,
    data_status: "published",
    data_note: null,
    published_at: null,
    ...overrides,
  };
}

function figure(overrides: Partial<PublicFigure>): PublicFigure {
  return {
    report_id: "r1",
    lens: "mda",
    econ_class: "capital",
    code: "0521001001",
    row_key: "row-1",
    name: "Ministry of Health",
    mda_code: null,
    original_budget: 1000,
    revised_budget: 1200,
    quarter_actual: 300,
    ytd_actual: 900,
    table_number: 4,
    page: 12,
    note: null,
    ...overrides,
  } as PublicFigure;
}

const dataset: PublicDataset = {
  reports: [report({}), report({ id: "r2", slug: "2026-Q4", data_status: "download_only" })],
  figures: [
    figure({}),
    figure({ code: null, mda_code: "MDA-9", name: 'Hospitals "Board", Kano', page: null, note: "line1\nline2" }),
    figure({ lens: "revenue", code: "0521001001", name: "IGR", econ_class: "revenue" as PublicFigure["econ_class"] }),
    figure({ code: null, mda_code: null, row_key: "rk-7", name: "Total" }),
    figure({ report_id: "r2", name: "Unpublished row" }),
  ],
  entities: [{ lens: "mda", code: "0521001001", name: "Ministry of Health (MOH)", short_name: "MOH", sort_order: 1 }],
};

describe("GET /api/public/dataset", () => {
  beforeEach(() => {
    mocks.loadPublicDataset.mockResolvedValue(dataset);
  });

  it("returns CSV by default with only published reports' figures", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    const res = await getDataset(new NextRequest("https://app.example.test/api/public/dataset"));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("Content-Disposition")).toBe('attachment; filename="kano-health-budget.csv"');
    expect(res.headers.get("X-Licence")).toBe("CC-BY-4.0");

    const lines = (await res.text()).split("\n");
    expect(lines[0]).toBe(
      "fiscal_year,quarter,report,table_kind,spending_type,code,name,display_name,original_budget,revised_budget,quarter_actual,year_to_date_actual,table_number,page,note,source_pdf",
    );
    const csv = lines.join("\n");
    expect(csv).not.toContain("Unpublished row");
    expect(lines[1]).toMatch(
      /^2026,3,Kano State 2026 Q3 Budget Performance Report,mda,capital,0521001001,Ministry of Health,Ministry of Health \(MOH\),1000,1200,300,900,4,12,,https?:\/\/[^,]+\/reports\/2026-Q3\/pdf\?page=12$/,
    );
    // Quotes, commas and newlines are escaped; mda_code is the code fallback; no page → no ?page.
    expect(csv).toContain('MDA-9,"Hospitals ""Board"", Kano",,');
    expect(csv).toContain('"line1\nline2"');
    expect(csv).toMatch(/\/reports\/2026-Q3\/pdf\n/);
    // row_key is the last fallback for the code column.
    expect(csv).toContain(",rk-7,Total,");
    // Download not recorded without Supabase settings.
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it("returns JSON with licence, columns and rows when format=json", async () => {
    const res = await getDataset(new NextRequest("https://app.example.test/api/public/dataset?format=json"));
    expect(res.headers.get("Content-Disposition")).toBe('attachment; filename="kano-health-budget.json"');
    const body = await res.json();
    expect(body.licence).toMatch(/^CC BY 4.0/);
    expect(Date.parse(body.generated_at)).not.toBeNaN();
    expect(body.columns).toHaveLength(16);
    expect(body.rows).toHaveLength(4);
    const revenue = body.rows.find((r: { name: string }) => r.name === "IGR");
    // Revenue rows look up display names under the mda lens.
    expect(revenue.display_name).toBe("Ministry of Health (MOH)");
    expect(body.rows[1].display_name).toBeNull();
  });

  it("records the download when Supabase is configured, and ignores failures", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://db.example.test");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "publishable");
    fake.client.rpc.mockRejectedValueOnce(new Error("rpc down"));
    const res = await getDataset(new NextRequest("https://app.example.test/api/public/dataset?format=csv"));
    expect(res.status).toBe(200);
    expect(mocks.createClient).toHaveBeenCalledWith("https://db.example.test", "publishable", { auth: { persistSession: false } });
    expect(fake.client.rpc).toHaveBeenCalledWith("record_public_download", { p_kind: "dataset", p_report_slug: null });
  });
});

// ---------------------------------------------------------------------------
// /api/public/revalidate
// ---------------------------------------------------------------------------

describe("POST /api/public/revalidate", () => {
  it("rejects unauthorised callers without revalidating", async () => {
    const res = await revalidate(cronPost("/api/public/revalidate", {}));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Missing credentials" });
    expect(mocks.revalidateTag).not.toHaveBeenCalled();
  });

  it("revalidates the public dataset tag for the cron secret", async () => {
    const res = await revalidate(cronPost("/api/public/revalidate"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ revalidated: true });
    expect(mocks.revalidateTag).toHaveBeenCalledWith("public-dataset");
  });

  it("accepts an admin session", async () => {
    fake.client.auth.getUser.mockResolvedValueOnce({ data: { user: { id: "a" } }, error: null } as never);
    fake.respond("profiles", "select", { data: { role: "admin" } });
    const res = await revalidate(cronPost("/api/public/revalidate", { Authorization: "Bearer t" }));
    expect(res.status).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// /api/public/bir-watch
// ---------------------------------------------------------------------------

function archive(html: string, ok = true, status = 200) {
  const fetchMock = vi.fn(async () => ({ ok, status, text: async () => html }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const ARCHIVE_HTML = `
  <ul>
    <li><a href="https://budget.kn.gov.ng/wp-content/2026-Q3-BPR.pdf">2026 Q3 Budget Performance Report</a></li>
    <li><a class="x" href="http://www.budget.kn.gov.ng/files/known.pdf"><span>2025 Q4</span> report</a></li>
    <li><a href="https://budget.kn.gov.ng/files/second.pdf">Second Quarter 2026 Report</a></li>
    <li><a href="https://budget.kn.gov.ng/files/fy.pdf">2024 Full Year Report</a></li>
    <li><a href="https://budget.kn.gov.ng/files/undated.pdf">Approved Budget</a></li>
    <li><a href="https://budget.kn.gov.ng/files/notes.docx">2026 Q1 notes</a></li>
  </ul>`;

describe("POST /api/public/bir-watch", () => {
  it("rejects unauthorised callers before fetching", async () => {
    const fetchMock = archive("");
    const res = await birWatch(cronPost("/api/public/bir-watch", { "x-cron-secret": "wrong" }));
    expect(res.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns 502 when the archive page is unavailable", async () => {
    archive("", false, 503);
    const res = await birWatch(cronPost("/api/public/bir-watch"));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "Archive page returned 503" });
  });

  it("returns 502 when the archive page cannot be reached at all", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new Error("getaddrinfo ENOTFOUND");
    }));
    const res = await birWatch(cronPost("/api/public/bir-watch"));
    expect(res.status).toBe(502);
    expect((await res.json()).error).toContain("ENOTFOUND");
  });

  it("returns 500 when known reports cannot be read", async () => {
    archive(ARCHIVE_HTML);
    fake.respond("bir_reports", "select", { error: { message: "select failed" } });
    const res = await birWatch(cronPost("/api/public/bir-watch"));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "select failed" });
  });

  it("records new PDFs unlisted, skips known/undated ones and notifies admins", async () => {
    const fetchMock = archive(ARCHIVE_HTML);
    fake.respond("bir_reports", "select", {
      data: [
        { source_url: "https://budget.kn.gov.ng/files/KNOWN.pdf", slug: "2025-Q4" },
        { source_url: "https://example.test/old.pdf", slug: "2026-Q2" },
      ],
    });
    fake.respond("profiles", "select", { data: [{ id: "admin-1" }, { id: "admin-2" }] });

    const res = await birWatch(cronPost("/api/public/bir-watch"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.checked).toBe(5);
    expect(body.found.map((f: { slug: string }) => f.slug)).toEqual([
      "2026-Q3",
      expect.stringMatching(/^2026-Q2-new-[0-9a-z]+$/),
      "2024-FY",
    ]);
    expect((fetchMock.mock.calls as unknown[][])[0][0]).toBe("https://budget.kn.gov.ng/budget-performance-report/");

    const inserts = fake.opsFor("bir_reports", "insert").map((op) => op.payload as Record<string, unknown>);
    expect(inserts[0]).toMatchObject({
      slug: "2026-Q3",
      fiscal_year: 2026,
      quarter: 3,
      full_year_only: false,
      title: "2026 Q3 Budget Performance Report",
      data_status: "download_only",
      is_listed: false,
    });
    expect(inserts[1]).toMatchObject({ fiscal_year: 2026, quarter: 2, full_year_only: false });
    expect(inserts[2]).toMatchObject({ slug: "2024-FY", quarter: 4, full_year_only: true });

    expect(fake.opsFor("profiles", "select")[0].filters).toEqual([["eq", "role", "admin"]]);
    const notifications = fake.opsFor("notifications", "insert")[0].payload as Array<Record<string, unknown>>;
    expect(notifications).toHaveLength(2);
    expect(notifications[0]).toMatchObject({
      recipient_id: "admin-1",
      notification_type: "bir_report_found",
      title: "3 new Budget Performance Reports on budget.kn.gov.ng",
    });
    expect(mocks.revalidateTag).toHaveBeenCalledWith("public-dataset");
  });

  it("does not report rows whose insert failed, and skips notifications when none were added", async () => {
    archive(`<a href="https://x.test/a.pdf">2026 Q1</a>`);
    fake.respond("bir_reports", "insert", { error: { message: "duplicate" } });
    const res = await birWatch(cronPost("/api/public/bir-watch"));
    expect(await res.json()).toEqual({ checked: 1, found: [] });
    expect(fake.opsFor("notifications")).toHaveLength(0);
    expect(mocks.revalidateTag).toHaveBeenCalled();
  });

  it("uses the singular title and a fallback label, and skips notifying when there are no admins", async () => {
    archive(`<a href="https://x.test/2026-first-quarter.pdf"><img src="i.png"></a>`);
    const res = await birWatch(cronPost("/api/public/bir-watch"));
    const body = await res.json();
    expect(body.found).toEqual([{ slug: "2026-Q1", url: "https://x.test/2026-first-quarter.pdf", label: "" }]);
    expect((fake.opsFor("bir_reports", "insert")[0].payload as { title: string }).title).toBe("Kano State 2026 report");
    expect(fake.opsFor("notifications")).toHaveLength(0);

    fake.respond("profiles", "select", { data: [{ id: "admin-1" }] });
    archive(`<a href="https://x.test/b.pdf">2027 Q2 report</a>`);
    await birWatch(cronPost("/api/public/bir-watch"));
    const [note] = fake.opsFor("notifications", "insert")[0].payload as Array<{ title: string; body: string }>;
    expect(note.title).toBe("1 new Budget Performance Report on budget.kn.gov.ng");
    expect(note.body).toMatch(/^2027 Q2 report\. Mirror, parse/);
  });
});
