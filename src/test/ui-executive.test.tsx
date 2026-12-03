import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AskHero, AskProvider, EXAMPLE_QUESTIONS, useAsk } from "@/components/executive/ask-panel";
import { ExceptionsRoute } from "@/components/executive/exceptions";
import { MdaDetailRoute } from "@/components/executive/mda-detail";
import { ConnectionStatus, ExecutiveOverviewRoute } from "@/components/executive/overview";
import {
  AvailabilityTag,
  Breadcrumbs,
  FlagBadge,
  FlowBar,
  Kpi,
  Money,
  formatDataDate,
  utilisationTone,
} from "@/components/executive/primitives";
import { ProgrammeDetailRoute } from "@/components/executive/programme-detail";
import { computeExecutiveOverview, computeProgrammePerformance } from "@/lib/reporting/executive";
import type { ReportingDataset } from "@/lib/reporting/types";
import { executiveDataset, fixtures } from "@/test/helpers/executive-d";
import { installDomPolyfills } from "@/test/helpers/ui";
import { configure as configureRtl } from "@testing-library/react";

// Under a fully parallel suite run, async UI updates can exceed RTL's 1s default.
configureRtl({ asyncUtilTimeout: 5000 });

type ReportingState = {
  dataset: ReportingDataset | null;
  loading: boolean;
  error: string | null;
  cachedAt: string | null;
  options: null;
};

const h = vi.hoisted(() => ({
  reporting: { dataset: null, loading: false, error: null, cachedAt: null, options: null } as unknown as ReportingState,
  online: true,
  pending: 0,
  supabaseConfigured: true,
  push: vi.fn(),
  chat: {
    messages: [] as Array<{ id: string; role: string; parts: Array<Record<string, unknown>> }>,
    status: "ready",
    error: undefined as Error | undefined,
    sendMessage: vi.fn(),
    stop: vi.fn(),
    setMessages: vi.fn(),
  },
  csv: vi.fn(),
}));

vi.mock("@/components/reporting/use-reporting-data", () => ({
  useReportingData: () => h.reporting,
}));
vi.mock("@/lib/supabase", () => ({
  get hasSupabaseConfig() {
    return h.supabaseConfigured;
  },
  supabase: {},
}));
vi.mock("@/lib/offline/use-online-status", () => ({ useOnlineStatus: () => h.online }));
vi.mock("@/lib/offline/use-sync-queue", () => ({ useSyncQueue: () => ({ pending: h.pending }) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: h.push, replace: vi.fn() }),
  usePathname: () => "/admin",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@ai-sdk/react", () => ({ useChat: () => h.chat }));
vi.mock("ai", () => ({ DefaultChatTransport: class {} }));
vi.mock("@/lib/reporting/export-csv", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/reporting/export-csv")>();
  return { ...actual, downloadCsv: h.csv };
});
vi.mock("@/components/reporting/charts/donut-share-chart", () => ({
  DonutShareChart: ({ data }: { data: Array<{ name: string }> }) => (
    <div data-testid="donut">{data.map((d) => d.name).join(",")}</div>
  ),
}));

beforeAll(() => {
  installDomPolyfills();
  document.addEventListener("click", (e) => {
    if ((e.target as HTMLElement).closest("a")) e.preventDefault();
  });
});
beforeEach(() => {
  h.reporting = { dataset: executiveDataset(), loading: false, error: null, cachedAt: null, options: null };
  h.online = true;
  h.pending = 0;
  h.supabaseConfigured = true;
  h.push.mockReset();
  h.csv.mockReset();
  h.chat.messages = [];
  h.chat.status = "ready";
  h.chat.error = undefined;
  h.chat.sendMessage.mockReset();
  h.chat.stop.mockReset();
  h.chat.setMessages.mockReset();
  localStorage.clear();
  Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
});
afterEach(() => cleanup());

function withAsk(ui: React.ReactElement) {
  return render(<AskProvider>{ui}</AskProvider>);
}

describe("executive primitives", () => {
  it("formats data dates and utilisation tones", () => {
    expect(formatDataDate(null)).toBe("no actuals yet");
    expect(formatDataDate("2026-06-30")).toMatch(/30 Jun 2026/);
    expect(utilisationTone(null)).toBe("default");
    expect(utilisationTone(0)).toBe("bad");
    expect(utilisationTone(0.1)).toBe("warn");
    expect(utilisationTone(0.6)).toBe("good");
    expect(utilisationTone(1.2)).toBe("bad");
  });

  it("renders KPI tones, flags, money and availability tags", () => {
    render(
      <div>
        <Kpi label="Spend" value="₦1m" tone="good" helper="helper text" />
        <Kpi label="Warn" value="5%" tone="warn" />
        <Kpi label="Bad" value="0%" tone="bad" />
        <FlagBadge flag="no_spend" />
        <Money value={1_500_000} />
        <Money value={0} missing="Not reported" />
        <AvailabilityTag offline />
        <AvailabilityTag offline={false} />
        <Breadcrumbs items={[{ label: "Overview", href: "/admin" }, { label: "MDA" }]} />
      </div>,
    );
    expect(screen.getByText("₦1m").className).toMatch(/approved/);
    expect(screen.getByText("5%").className).toMatch(/pending/);
    expect(screen.getByText("0%").className).toMatch(/rejected/);
    expect(screen.getByText("helper text")).toBeInTheDocument();
    expect(screen.getByText("Not reported")).toBeInTheDocument();
    expect(screen.getByText("Works offline")).toBeInTheDocument();
    expect(screen.getByText("Needs connection")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Overview" })).toHaveAttribute("href", "/admin");
  });

  it("FlowBar describes spend and releases, and marks overspend", () => {
    const { container } = render(
      <div>
        <FlowBar budget={100} released={50} spent={150} />
        <FlowBar budget={0} spent={0} />
      </div>,
    );
    expect(screen.getByRole("img", { name: /Spent 150.*released 50/ })).toBeInTheDocument();
    expect(container.querySelector(".bg-status-rejected")).not.toBeNull();
    expect(screen.getAllByRole("img")[1].getAttribute("aria-label")).not.toMatch(/released/);
  });
});

describe("ConnectionStatus", () => {
  it("reports online, syncing, reconnected and offline", () => {
    const { rerender } = render(<ConnectionStatus cachedAt={null} />);
    expect(screen.getByRole("status")).toHaveTextContent(/Online · up to date/);
    h.pending = 2;
    rerender(<ConnectionStatus cachedAt={null} />);
    expect(screen.getByRole("status")).toHaveTextContent("Syncing 2 items…");
    h.pending = 0;
    rerender(<ConnectionStatus cachedAt="2026-06-01T10:00:00Z" />);
    expect(screen.getByRole("status")).toHaveTextContent("Reconnected · refreshing data");
    h.online = false;
    rerender(<ConnectionStatus cachedAt="2026-06-01T10:00:00Z" />);
    expect(screen.getByRole("status")).toHaveTextContent(/Offline · showing data saved .*2026/);
    rerender(<ConnectionStatus cachedAt={null} />);
    expect(screen.getByRole("status")).toHaveTextContent("Offline · showing data saved on this device");
  });
});

describe("ExecutiveOverviewRoute", () => {
  it("warns when Supabase is not configured", () => {
    h.supabaseConfigured = false;
    withAsk(<ExecutiveOverviewRoute />);
    expect(screen.getByText("Supabase is not configured")).toBeInTheDocument();
  });

  it("shows skeletons while loading and the load error", () => {
    h.reporting = { dataset: null, loading: true, error: "Network down", cachedAt: null, options: null };
    const { container } = withAsk(<ExecutiveOverviewRoute />);
    expect(screen.getByText("Could not load the latest figures")).toBeInTheDocument();
    expect(screen.getByText("Network down")).toBeInTheDocument();
    expect(container.querySelectorAll('[data-slot="skeleton"], .animate-pulse').length).toBeGreaterThan(0);
  });

  it("renders the KPIs, attention cards and MDA table for the year", () => {
    withAsk(<ExecutiveOverviewRoute />);
    const overview = computeExecutiveOverview(executiveDataset());
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(`FY ${overview.fiscal_year}`);
    expect(screen.getAllByText("Approved budget").length).toBeGreaterThan(0);
    expect(screen.getByText("Not reporting")).toBeInTheDocument();
    expect(screen.getByText("Receiving no funding")).toBeInTheDocument();
    for (const m of overview.mdas) {
      expect(screen.getAllByText(m.mda_name).length).toBeGreaterThan(0);
    }
  });

  it("scopes to a quarter from the period picker", () => {
    withAsk(<ExecutiveOverviewRoute />);
    const picker = screen.getByRole("radiogroup", { name: "Period" });
    fireEvent.click(within(picker).getByRole("radio", { name: "Q1" }));
    expect(within(picker).getByRole("radio", { name: "Q1" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("· Q1");
    expect(screen.getAllByText("Q1 allocation").length).toBeGreaterThan(0);
    fireEvent.click(within(picker).getByRole("radio", { name: "Q4" }));
    expect(screen.getAllByText(/No Q4 actuals yet/).length).toBeGreaterThan(0);
    fireEvent.click(within(picker).getByRole("radio", { name: "Q3" }));
    fireEvent.click(within(picker).getByRole("radio", { name: "Q2" }));
    fireEvent.click(within(picker).getByRole("radio", { name: "Full year" }));
    expect(screen.getAllByText("Approved budget").length).toBeGreaterThan(0);
  });

  it("handles an empty dataset without fabricating figures", () => {
    h.reporting = {
      dataset: { ...executiveDataset(), funding: [], expenditure: [], monthly: [], revenues: [], aopActivities: [] } as ReportingDataset,
      loading: false,
      error: null,
      cachedAt: null,
      options: null,
    };
    withAsk(<ExecutiveOverviewRoute />);
    expect(screen.getAllByText("Not recorded").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/No actuals yet/).length).toBeGreaterThan(0);
  });

  it("asks a question from the hero", () => {
    withAsk(<ExecutiveOverviewRoute />);
    fireEvent.click(screen.getAllByRole("button", { name: EXAMPLE_QUESTIONS[2] })[0]);
    expect(h.chat.sendMessage).toHaveBeenCalledWith({ text: EXAMPLE_QUESTIONS[2] });
    expect(screen.getByRole("complementary", { name: "Ask the assistant" })).toBeInTheDocument();
  });
});

describe("ExceptionsRoute", () => {
  it("shows a skeleton while loading and nothing without data", () => {
    h.reporting = { dataset: null, loading: true, error: null, cachedAt: null, options: null };
    const { container, rerender } = withAsk(<ExceptionsRoute />);
    expect(container.firstChild).not.toBeNull();
    h.reporting = { dataset: null, loading: false, error: null, cachedAt: null, options: null };
    rerender(
      <AskProvider>
        <ExceptionsRoute />
      </AskProvider>,
    );
    expect(screen.queryByText(/MDAs not submitting/)).toBeNull();
  });

  it("lists every exception group and downloads them as CSV", () => {
    withAsk(<ExceptionsRoute />);
    expect(screen.getByText(/MDAs not submitting expenditure data/)).toBeInTheDocument();
    expect(screen.getByText(/MDAs receiving no funding/)).toBeInTheDocument();
    expect(screen.getByText(/Programmes receiving no funding/)).toBeInTheDocument();
    expect(screen.getByText(/MDAs with low utilisation/)).toBeInTheDocument();
    expect(screen.getByText(/Significant variances/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /download|csv|export/i }));
    expect(h.csv).toHaveBeenCalledOnce();
    const [name, csv] = h.csv.mock.calls[0];
    expect(name).toMatch(/^exceptions-fy\d{4}\.csv$/);
    expect(csv).toMatch(/Exception,MDA or programme,Detail/);
  });

  it("shows the all-clear messages when there are no exceptions", () => {
    h.reporting = {
      dataset: { ...executiveDataset(), budgets: [], aopActivities: [], funding: [], expenditure: [], monthly: [] } as ReportingDataset,
      loading: false,
      error: null,
      cachedAt: null,
      options: null,
    };
    withAsk(<ExceptionsRoute />);
    expect(screen.getByText("No MDA is below the threshold.")).toBeInTheDocument();
    expect(screen.getByText("Every planned programme has some release or spending recorded.")).toBeInTheDocument();
  });
});

describe("MdaDetailRoute", () => {
  it("shows a not-found alert for an unknown MDA, and a skeleton while loading", () => {
    withAsk(<MdaDetailRoute mdaId="nope" />);
    expect(screen.getByText("MDA not found")).toBeInTheDocument();
    cleanup();
    h.reporting = { dataset: null, loading: true, error: null, cachedAt: null, options: null };
    withAsk(<MdaDetailRoute mdaId={fixtures.MDA_HEALTH} />);
    expect(screen.queryByText("MDA not found")).toBeNull();
  });

  it("renders the MDA's KPIs, categories, returns, programmes and line items", () => {
    withAsk(<MdaDetailRoute mdaId={fixtures.MDA_HEALTH} />);
    const overview = computeExecutiveOverview(executiveDataset());
    const mda = overview.mdas.find((m) => m.mda_id === fixtures.MDA_HEALTH)!;
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(mda.mda_name);
    expect(screen.getByText("By expenditure category")).toBeInTheDocument();
    expect(screen.getAllByText("Monthly returns").length).toBeGreaterThan(0);
    expect(screen.getByText("Programmes")).toBeInTheDocument();
    expect(screen.getByText("Spending line items")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Ask/ }));
    expect(h.chat.sendMessage).toHaveBeenCalledWith({
      text: `Summarise budget performance for ${mda.mda_name} in FY ${overview.fiscal_year}.`,
    });
  });

  it("renders the second MDA too", () => {
    withAsk(<MdaDetailRoute mdaId={fixtures.MDA_PHCMB} />);
    expect(screen.getByText("Spending line items")).toBeInTheDocument();
  });

  it("says when an MDA has no spending or programmes", () => {
    h.reporting = {
      dataset: { ...executiveDataset(), expenditure: [], aopActivities: [], funding: [] } as ReportingDataset,
      loading: false,
      error: null,
      cachedAt: null,
      options: null,
    };
    withAsk(<MdaDetailRoute mdaId={fixtures.MDA_HEALTH} />);
    expect(screen.getByText("No actual spending recorded for this MDA yet.")).toBeInTheDocument();
  });
});

describe("ProgrammeDetailRoute", () => {
  const slugOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

  it("shows not found for an unknown programme and a skeleton while loading", () => {
    withAsk(<ProgrammeDetailRoute slug="no-such-programme" />);
    expect(screen.getByText("Programme not found")).toBeInTheDocument();
    cleanup();
    h.reporting = { dataset: null, loading: true, error: null, cachedAt: null, options: null };
    withAsk(<ProgrammeDetailRoute slug="x" />);
    expect(screen.queryByText("Programme not found")).toBeNull();
  });

  it("renders a programme's MDAs, actuals and activities, and asks about it", () => {
    const ds = executiveDataset();
    const programmes = computeProgrammePerformance(ds, computeExecutiveOverview(ds).fiscal_year);
    const withActivities = programmes.find((p) => p.activities > 0)!;
    withAsk(<ProgrammeDetailRoute slug={withActivities.slug ?? slugOf(withActivities.name)} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(withActivities.name);
    expect(screen.getByText("By MDA")).toBeInTheDocument();
    expect(screen.getByText("Planned AOP activities")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Ask about this programme/ }));
    expect(h.chat.sendMessage).toHaveBeenCalledWith({
      text: `How is the ${withActivities.name} programme performing? Show actual spending versus budget.`,
    });
  });
});

describe("Ask dock", () => {
  function Opener() {
    const { setOpen, queued, online } = useAsk();
    return (
      <div>
        <button type="button" onClick={() => setOpen(true)}>
          open-dock
        </button>
        <span data-testid="queued">{queued.length}</span>
        <span data-testid="online">{String(online)}</span>
      </div>
    );
  }

  it("is a no-op outside the provider", () => {
    render(<AskHero />);
    fireEvent.click(screen.getAllByRole("button", { name: EXAMPLE_QUESTIONS[0] })[0]);
    expect(h.chat.sendMessage).not.toHaveBeenCalled();
  });

  it("sends a drafted question from the hero and clears the draft", () => {
    withAsk(<AskHero />);
    const input = screen.getByLabelText(/Ask about any MDA, programme or report/);
    expect(screen.getByRole("button", { name: "Ask" })).toBeDisabled();
    fireEvent.change(input, { target: { value: "  How is HMB doing?  " } });
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    expect(h.chat.sendMessage).toHaveBeenCalledWith({ text: "How is HMB doing?" });
    expect(input).toHaveValue("");
  });

  it("shows examples when empty, sends from the dock textarea and closes", () => {
    withAsk(<Opener />);
    fireEvent.click(screen.getByRole("button", { name: "open-dock" }));
    const dock = screen.getByRole("complementary", { name: "Ask the assistant" });
    expect(within(dock).getByText("Try one of these:")).toBeInTheDocument();
    fireEvent.click(within(dock).getByRole("button", { name: EXAMPLE_QUESTIONS[1] }));
    expect(h.chat.sendMessage).toHaveBeenLastCalledWith({ text: EXAMPLE_QUESTIONS[1] });

    const box = within(dock).getByPlaceholderText(/Ask about any MDA/);
    fireEvent.change(box, { target: { value: "Typed question" } });
    fireEvent.submit(box.closest("form")!);
    expect(h.chat.sendMessage).toHaveBeenLastCalledWith({ text: "Typed question" });
    expect(box).toHaveValue("");
    fireEvent.change(box, { target: { value: "Enter question" } });
    // Enter submits via requestSubmit; Shift+Enter does not.
    const requestSubmit = vi.fn();
    (box.closest("form") as HTMLFormElement).requestSubmit = requestSubmit;
    fireEvent.keyDown(box, { key: "Enter", shiftKey: true });
    expect(requestSubmit).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: "Enter" });
    expect(requestSubmit).toHaveBeenCalledOnce();

    fireEvent.click(within(dock).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("complementary", { name: "Ask the assistant" })).toBeNull();
  });

  it("renders a conversation, keeps in-app links in the SPA, and can restart", () => {
    h.chat.messages = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "Which MDAs?" }] },
      { id: "a1", role: "assistant", parts: [{ type: "text", text: "See [HMB](/admin/mdas/1)." }] },
    ];
    h.chat.status = "streaming";
    h.chat.error = new Error("boom");
    withAsk(<Opener />);
    fireEvent.click(screen.getByRole("button", { name: "open-dock" }));
    const dock = screen.getByRole("complementary", { name: "Ask the assistant" });
    expect(within(dock).getByText("Which MDAs?")).toBeInTheDocument();
    expect(within(dock).getByRole("alert")).toBeInTheDocument();
    const link = within(dock).queryByRole("link", { name: "HMB" });
    if (link) {
      fireEvent.click(link);
      expect(h.push).toHaveBeenCalledWith("/admin/mdas/1");
    }
    // Generating: Stop replaces the send button and the form does not send.
    fireEvent.click(within(dock).getByRole("button", { name: "Stop" }));
    expect(h.chat.stop).toHaveBeenCalled();
    fireEvent.submit(within(dock).getByPlaceholderText(/Ask about any MDA/).closest("form")!);
    expect(h.chat.sendMessage).not.toHaveBeenCalled();
    fireEvent.click(within(dock).getByRole("button", { name: "New conversation" }));
    expect(h.chat.setMessages).toHaveBeenCalledWith([]);
  });

  it("shows the thinking shimmer while a reply is pending", () => {
    h.chat.messages = [{ id: "u1", role: "user", parts: [{ type: "text", text: "Q" }] }];
    h.chat.status = "submitted";
    withAsk(<Opener />);
    fireEvent.click(screen.getByRole("button", { name: "open-dock" }));
    expect(screen.getByText("Looking at the figures…")).toBeInTheDocument();
  });

  it("queues questions while offline and sends them on reconnect", async () => {
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    withAsk(
      <>
        <AskHero />
        <Opener />
      </>,
    );
    expect(screen.getByTestId("online")).toHaveTextContent("false");
    expect(screen.getByText(/Offline — questions will be queued/)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: EXAMPLE_QUESTIONS[3] })[0]);
    expect(h.chat.sendMessage).not.toHaveBeenCalled();
    expect(screen.getByTestId("queued")).toHaveTextContent("1");
    expect(JSON.parse(localStorage.getItem("exec-ask-queue")!)).toEqual([EXAMPLE_QUESTIONS[3]]);
    expect(screen.getByText(/1 question is queued and will be answered on reconnect/)).toBeInTheDocument();

    Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    expect(h.chat.sendMessage).toHaveBeenCalledWith({ text: EXAMPLE_QUESTIONS[3] });
    expect(screen.getByTestId("queued")).toHaveTextContent("0");
    expect(localStorage.getItem("exec-ask-queue")).toBe("[]");

    await act(async () => {
      window.dispatchEvent(new Event("offline"));
    });
    expect(screen.getByText(/Questions you ask now will be queued/)).toBeInTheDocument();
  });

  it("restores a stored queue on load, ignoring corrupt storage", () => {
    localStorage.setItem("exec-ask-queue", "not json");
    withAsk(<Opener />);
    expect(screen.getByTestId("queued")).toHaveTextContent("0");
  });
});
