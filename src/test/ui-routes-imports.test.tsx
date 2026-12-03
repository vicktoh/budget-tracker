import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImportsRoute } from "@/routes/imports";
import { ImportBatchRoute } from "@/routes/import-batch";
import { makeBatch, makeRow } from "@/test/helpers/imports-e";
import { configure as configureRtl } from "@testing-library/react";

// Under a fully parallel suite run, async UI updates can exceed RTL's 1s default.
configureRtl({ asyncUtilTimeout: 5000 });

const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn() }),
  usePathname: () => "/imports",
  useSearchParams: () => new URLSearchParams(),
}));
const online = vi.hoisted(() => ({ value: true }));
vi.mock("@/lib/offline/use-online-status", () => ({ useOnlineStatus: () => online.value }));

const fetchMock = vi.fn();
function respond(body: unknown, ok = true) {
  return Promise.resolve({ ok, json: () => Promise.resolve(body) });
}

beforeEach(() => {
  fetchMock.mockReset();
  push.mockReset();
  online.value = true;
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ImportsRoute", () => {
  it("lists batches and uploads a file then navigates to the batch", async () => {
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === "POST") return respond({ id: "new-batch" });
      return respond({
        ledgers: ["expenditure"],
        max_file_bytes: 10,
        batches: [
          makeBatch({ summary: { counts: { total: 4, eligible: 3, blocked: 1, duplicate: 0, excluded: 0 } } as never }),
          makeBatch({
            id: "b2",
            source_file_name: "done.csv",
            status: "completed",
            summary: {},
            receipt: { inserted_count: 2, inserted_total: "20.00" } as never,
          }),
        ],
      });
    });
    render(<ImportsRoute />);
    expect(await screen.findByRole("link", { name: "payments.xlsx" })).toHaveAttribute("href", "/imports/batch-1");
    expect(screen.getByText("3 / 4")).toBeInTheDocument();
    expect(screen.getByText(/^2 · /)).toBeInTheDocument();
    // Single ledger is preselected.
    expect(screen.getByLabelText("What does each row record?")).toHaveValue("expenditure");
    const button = screen.getByRole("button", { name: "Upload and inspect" });
    expect(button).toBeDisabled();
    const file = new File(["a,b"], "ledger.csv", { type: "text/csv" });
    fireEvent.change(document.getElementById("import-file")!, { target: { files: [file] } });
    expect(screen.getByText("ledger.csv")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Upload and inspect" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/imports/new-batch"));
    const [, init] = fetchMock.mock.calls.find(([, i]) => i?.method === "POST")!;
    expect((init.body as FormData).get("ledger_type")).toBe("expenditure");
    expect((init.body as FormData).get("file")).toBeInstanceOf(File);
  });

  it("shows upload errors and network failures", async () => {
    let call = 0;
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        call += 1;
        if (call === 1) return respond({ error: "Too many rows" }, false);
        if (call === 2) return respond({}, false);
        return Promise.reject(new Error("offline"));
      }
      return respond({ ledgers: ["funding", "expenditure"], max_file_bytes: 10, batches: [] });
    });
    render(<ImportsRoute />);
    expect(await screen.findByText("No imports yet")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("What does each row record?"), { target: { value: "funding" } });
    fireEvent.change(document.getElementById("import-file")!, { target: { files: [new File(["x"], "f.xlsx")] } });
    fireEvent.click(screen.getByRole("button", { name: "Upload and inspect" }));
    expect((await screen.findAllByText("Too many rows")).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Upload and inspect" }));
    expect((await screen.findAllByText("The file could not be uploaded.")).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Upload and inspect" }));
    expect((await screen.findAllByText(/did not reach the server/)).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: /Remove file/ }));
    expect(screen.getByRole("button", { name: "Upload and inspect" })).toBeDisabled();
  });

  it("shows load errors and offline warning", async () => {
    online.value = false;
    fetchMock.mockImplementation(() => respond({ error: "Not allowed" }, false));
    render(<ImportsRoute />);
    expect(await screen.findByText("Not allowed")).toBeInTheDocument();
    expect(screen.getByText("You're offline")).toBeInTheDocument();
    cleanup();
    fetchMock.mockImplementation(() => respond({}, false));
    render(<ImportsRoute />);
    expect(await screen.findByText("Your imports could not be loaded.")).toBeInTheDocument();
  });
});

const ai = {
  configured: true,
  model: "gpt",
  calls_used: 1,
  calls_limit: 5,
  heuristics: null,
  classification: null,
  classification_error: null,
  mapping_suggestions: {
    suggestions: [{ field: "expenditure_category", header: "Category", confidence: 0.8, reason: "r" }],
    model: "gpt",
    at: "now",
    sheet: "Payments",
  },
};

function detail(overrides: Record<string, unknown> = {}, batchOverrides = {}) {
  return {
    batch: makeBatch({ summary: { counts: { total: 1, eligible: 1, blocked: 0, duplicate: 0, excluded: 0 }, eligible_total: "1000.00" }, ...batchOverrides }),
    rows: [makeRow()],
    labels: { "mda-a": "Ministry of Health" },
    permitted_mdas: [{ id: "mda-a", name: "Ministry of Health" }],
    default_choices: {},
    is_owner: true,
    ai,
    questions: [
      {
        key: "q1",
        field: "programme_area",
        source_text: "PHC care",
        rows: 1,
        answer: undefined,
        options: [{ id: "pa-1", name: "PHC" }],
        suggestion: null,
      },
    ],
    ...overrides,
  };
}

async function settle() {
  await waitFor(() => expect(screen.getByText("Cancel batch").closest("button")).toBeEnabled());
}

function lastPost() {
  const posts = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
  return JSON.parse(posts.at(-1)![1].body as string);
}

describe("ImportBatchRoute", () => {
  it("shows a load error when the batch is unavailable", async () => {
    fetchMock.mockImplementation(() => respond({ error: "Not your batch" }, false));
    render(<ImportBatchRoute id="batch-1" />);
    expect(await screen.findByText("Not your batch")).toBeInTheDocument();
    cleanup();
    fetchMock.mockImplementation(() => respond({}, false));
    render(<ImportBatchRoute id="batch-1" />);
    expect(await screen.findByText("This import could not be loaded.")).toBeInTheDocument();
  });

  it("renders all owner panels and posts each action", { timeout: 30000 }, async () => {
    fetchMock.mockImplementation(() => respond(detail(), true));
    render(<ImportBatchRoute id="batch-1" />);
    expect(await screen.findByText("payments.xlsx")).toBeInTheDocument();
    expect(screen.getByText(/SHA-256 abc…/)).toHaveTextContent(`sheet "Payments"`);
    expect(screen.getByRole("link", { name: /Issue report/ })).toHaveAttribute("href", "/api/imports/batch-1/report");
    expect(screen.getByText("Questions about values")).toBeInTheDocument();
    expect(screen.getByText(/AI suggests/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Analyze sheets with AI/ }));
    await waitFor(() => expect(lastPost()).toEqual({ action: "analyze_workbook" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Use this sheet" }));
    await waitFor(() => expect(lastPost()).toEqual({ action: "select_sheet", sheet_name: "Budget" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Ask AI again/ }));
    await waitFor(() => expect(lastPost()).toEqual({ action: "suggest_mapping" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Suggest answers with AI/ }));
    await waitFor(() => expect(lastPost()).toEqual({ action: "suggest_values" }));
    await settle();
    fireEvent.change(screen.getByLabelText("Meaning of PHC care"), { target: { value: "pa-1" } });
    fireEvent.click(screen.getByRole("button", { name: /Save 1 answer/ }));
    await waitFor(() => expect(lastPost().action).toBe("answer_values"));
    await settle();
    fireEvent.change(document.getElementById("date-convention")!, { target: { value: "mdy" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply and check rows" }));
    await waitFor(() => expect(lastPost().action).toBe("set_mapping"));
    await settle();
    fireEvent.click(screen.getByRole("tab", { name: /Ready/ }));
    fireEvent.click(screen.getByRole("button", { name: "Exclude" }));
    await waitFor(() => expect(lastPost()).toEqual({ action: "update_row", row_id: "row-1", user_excluded: true }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Insert 1 expenditure entry/ }));
    await waitFor(() => expect(lastPost()).toEqual({ action: "commit", plan_hash: "plan-1" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Cancel batch" }));
    await waitFor(() => expect(lastPost()).toEqual({ action: "cancel" }));
    await settle();
  });

  it("surfaces action errors and lost responses, then reloads", async () => {
    let posts = 0;
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        posts += 1;
        if (posts === 1) return respond({ error: "Plan is stale" }, false);
        if (posts === 2) return respond({}, false);
        return Promise.reject(new Error("net"));
      }
      return respond(detail({ questions: [] }, { last_error: "Previous failure" }));
    });
    render(<ImportBatchRoute id="batch-1" />);
    expect(await screen.findByText("Previous failure")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel batch" }));
    expect(await screen.findByText("Plan is stale")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel batch" }));
    expect(await screen.findByText("The request failed.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel batch" }));
    expect(await screen.findByText(/server didn't respond/)).toBeInTheDocument();
  });

  it("shows receipts for completed batches and the cancelled notice", async () => {
    const receipt = {
      ledger_type: "expenditure",
      inserted_count: 1,
      inserted_total: "1000.00",
      committed_at: "2026-11-02T09:00:00Z",
      plan_hash: "plan-1",
      entries: [{ row_id: "row-1", source_row_number: 2, entry_id: "e1", public_id: "EXP-1", amount: 1000 }],
      not_inserted: { blocked: 0, duplicate: 0, excluded: 0 },
    };
    fetchMock.mockImplementation(() => respond(detail({ receipt, is_owner: false }, { status: "completed", source_format: "csv", sheet_name: "CSV" })));
    render(<ImportBatchRoute id="batch-1" />);
    expect(await screen.findByRole("link", { name: "EXP-1" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel batch" })).toBeNull();
    cleanup();
    online.value = false;
    fetchMock.mockImplementation(() => respond(detail({ rows: [] }, { status: "cancelled" })));
    render(<ImportBatchRoute id="batch-1" />);
    expect(await screen.findByText(/This batch was cancelled/)).toBeInTheDocument();
    expect(screen.queryByText("You're offline")).toBeNull();
    cleanup();
    fetchMock.mockImplementation(() => respond(detail({ rows: [] }, { status: "needs_sheet" })));
    render(<ImportBatchRoute id="batch-1" />);
    expect(await screen.findByText("You're offline")).toBeInTheDocument();
    expect(screen.getByText("Choose the sheet to import")).toBeInTheDocument();
  });
});
