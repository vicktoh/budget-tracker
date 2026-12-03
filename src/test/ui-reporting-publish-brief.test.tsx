/**
 * PublishBriefButton: admin-only control that freezes the CSO Accountability
 * Brief as a PDF and lists it on the public Reports page.
 */
import * as React from "react";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adminProfile, mdaSubmitterProfile, renderWithAuth } from "@/test/helpers/ui";
import { makeFakeSupabase } from "@/test/helpers/reporting-c";

const state = vi.hoisted(() => ({ client: null as unknown }));

vi.mock("@/lib/supabase", () => ({
  hasSupabaseConfig: true,
  get supabase() {
    return state.client;
  },
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock("@/lib/reporting/export-pdf", () => ({
  exportElementToPdf: vi.fn(),
  exportElementToPdfBlob: vi.fn(),
}));

import { toast } from "sonner";
import { exportElementToPdfBlob } from "@/lib/reporting/export-pdf";
import {
  briefPeriodPublished,
  PublishBriefButton,
} from "@/components/reporting/reports/cso/publish-brief";
import { configure as configureRtl } from "@testing-library/react";

// Under a fully parallel suite run, async UI updates can exceed RTL's 1s default.
configureRtl({ asyncUtilTimeout: 5000 });


const existingBrief = {
  id: "brief-1",
  storage_path: "accountability-brief-fy2026-q1.pdf",
  published_at: "2026-05-02T10:00:00Z",
  quarter: 1,
};

function setup({
  published = [{ fiscal_year: 2026, quarter: 1 }],
  briefs = [] as unknown[],
  writeError = null as unknown,
} = {}) {
  const fake = makeFakeSupabase({
    budget_implementation_report_publications: { data: published, error: null },
    public_briefs: (calls) => {
      const verbs = calls.map(([name]) => name);
      if (verbs.includes("insert") || verbs.includes("update") || verbs.includes("delete")) {
        return { data: null, error: writeError };
      }
      return { data: briefs, error: null };
    },
  });
  state.client = fake;
  return fake;
}

const fetchMock = vi.fn().mockResolvedValue({ ok: true });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  vi.mocked(exportElementToPdfBlob).mockResolvedValue(new Blob(["%PDF"]));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderButton(
  props: Partial<React.ComponentProps<typeof PublishBriefButton>> = {},
  profile = adminProfile(),
) {
  const capture = vi.fn(() => document.createElement("div"));
  renderWithAuth(
    <PublishBriefButton
      fiscalYear={2026}
      quarter={1}
      periodSlug="fy2026-q1"
      periodLabel="Q1 FY 2026"
      publisher="Kano Health Budget Network"
      capture={capture}
      disabled={false}
      {...props}
    />,
    { profile },
  );
  return capture;
}

describe("briefPeriodPublished", () => {
  it("requires the exact quarter, or all four for a full year", () => {
    const pubs = [1, 2, 3].map((quarter) => ({ fiscal_year: 2026, quarter }));
    expect(briefPeriodPublished(pubs, 2026, 2)).toBe(true);
    expect(briefPeriodPublished(pubs, 2026, 4)).toBe(false);
    expect(briefPeriodPublished(pubs, 2026, null)).toBe(false);
    expect(briefPeriodPublished([...pubs, { fiscal_year: 2026, quarter: 4 }], 2026, null)).toBe(true);
    expect(briefPeriodPublished(pubs, 2025, 1)).toBe(false);
  });
});

describe("PublishBriefButton", () => {
  it("renders nothing for non-admins", () => {
    setup();
    renderButton({}, mdaSubmitterProfile());
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("renders nothing without a fiscal year", () => {
    setup();
    renderButton({ fiscalYear: null });
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("is blocked for a quarter that is not officially published", async () => {
    setup({ published: [] });
    renderButton();
    expect(await screen.findByText("Not a published quarter")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /publish to public site/i })).toBeDisabled();
  });

  it("publishes a new brief: uploads the PDF, inserts the row and revalidates", async () => {
    const fake = setup();
    const capture = renderButton();
    const button = screen.getByRole("button", { name: /publish to public site/i });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Q1 FY 2026");
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Published to the public Reports page."),
    );
    expect(capture).toHaveBeenCalled();
    expect(fake.storageUpload).toHaveBeenCalledWith(
      "accountability-brief-fy2026-q1.pdf",
      expect.any(Blob),
      expect.objectContaining({ contentType: "application/pdf", upsert: true }),
    );
    const insert = fake.log
      .filter((entry) => entry.table === "public_briefs")
      .flatMap((entry) => entry.calls)
      .find(([name]) => name === "insert");
    expect(insert?.[1][0]).toMatchObject({
      kind: "accountability_brief",
      fiscal_year: 2026,
      quarter: 1,
      publisher: "Kano Health Budget Network",
      published_by: "user-1",
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/public/revalidate",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("republishes over an existing brief with an update", async () => {
    const fake = setup({ briefs: [existingBrief] });
    renderButton();
    const button = await screen.findByRole("button", { name: /republish to public site/i });
    await waitFor(() => expect(button).toBeEnabled());
    expect(screen.getByText(/Live since/)).toBeInTheDocument();
    fireEvent.click(button);
    expect(screen.getByRole("alertdialog")).toHaveTextContent("replaces the version published earlier");
    fireEvent.click(screen.getByRole("button", { name: "Republish" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    const verbs = fake.log
      .filter((entry) => entry.table === "public_briefs")
      .flatMap((entry) => entry.calls.map(([name]) => name));
    expect(verbs).toContain("update");
    expect(verbs).not.toContain("insert");
  });

  it("toasts the database error when publishing fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    setup({ writeError: new Error("RLS rejected") });
    renderButton();
    const button = screen.getByRole("button", { name: /publish to public site/i });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("RLS rejected"));
  });

  it("refuses to publish when the document is not captured yet", async () => {
    setup();
    renderWithAuth(
      <PublishBriefButton
        fiscalYear={2026}
        quarter={1}
        periodSlug="fy2026-q1"
        periodLabel="Q1 FY 2026"
        publisher="P"
        capture={() => null}
        disabled={false}
      />,
    );
    const button = screen.getByRole("button", { name: /publish to public site/i });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    expect(toast.error).toHaveBeenCalledWith(
      "The brief is not ready to publish yet. Wait for it to load and try again.",
    );
  });

  it("removes a published brief after confirmation", async () => {
    const fake = setup({ briefs: [existingBrief] });
    renderButton();
    fireEvent.click(await screen.findByRole("button", { name: /remove from public site/i }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("will no longer be listed");
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Removed from the public site."),
    );
    expect(fake.storageRemove).toHaveBeenCalledWith([existingBrief.storage_path]);
  });

  it("toasts when removal fails", async () => {
    setup({ briefs: [existingBrief], writeError: new Error("cannot delete") });
    renderButton();
    fireEvent.click(await screen.findByRole("button", { name: /remove from public site/i }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("cannot delete"));
  });

  it("closes the confirmation on cancel", async () => {
    setup();
    renderButton();
    const button = screen.getByRole("button", { name: /publish to public site/i });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});
