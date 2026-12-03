import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AskProvider, useAsk } from "@/components/public/ask-context";
import { AskButton, AskHeaderButton, AskPanel } from "@/components/public/ask-panel";
import { AskTableCard } from "@/components/public/ask-table";
import { BudgetBar, SharePill } from "@/components/public/budget-bar";
import { AskBand, KpiTiles, SpendingDonut, TopMdas, YearColumns } from "@/components/public/landing";
import { KanoMap } from "@/components/public/kano-map";
import { CountUp, GrowBar, PublicMotion, Reveal, Ring } from "@/components/public/motion";
import { PageHero } from "@/components/public/page-hero";
import { PhcView, type PhcReport } from "@/components/public/phc-view";
import { RevenueView } from "@/components/public/revenue-view";
import { SiteHeader } from "@/components/public/site-header";
import { KANO_LGAS } from "@/lib/public/kano-map";
import type { AssistantTableInput } from "@/lib/public/assistant-table";
import { installDomPolyfills, makeProfile, membership, renderWithAuth } from "@/test/helpers/ui";
import { configure as configureRtl } from "@testing-library/react";

// Under a fully parallel suite run, async UI updates can exceed RTL's 1s default.
configureRtl({ asyncUtilTimeout: 5000 });

const nav = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }));
vi.mock("next/image", () => ({
  // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
  default: ({ priority: _p, ...props }: Record<string, unknown>) => <img {...(props as object)} />,
}));
vi.mock("next/dynamic", () => ({
  default: () =>
    function AskViewStub({ variant }: { variant?: string }) {
      return <div data-testid="ask-view">{variant}</div>;
    },
}));

/** IntersectionObserver that reports every target as visible right away. */
class VisibleObserver {
  constructor(private cb: IntersectionObserverCallback) {}
  observe(target: Element) {
    this.cb(
      [{ isIntersecting: true, target, intersectionRatio: 1 } as unknown as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    );
  }
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

beforeAll(() => {
  installDomPolyfills();
  (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = VisibleObserver;
  // jsdom cannot navigate: keep link clicks in-page.
  document.addEventListener("click", (e) => {
    if ((e.target as HTMLElement).closest("a")) e.preventDefault();
  });
});
beforeEach(() => {
  nav.pathname = "/";
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function AskState() {
  const { open, pending, takePending } = useAsk();
  return (
    <div>
      <span data-testid="open">{String(open)}</span>
      <span data-testid="pending">{pending ?? ""}</span>
      <button type="button" onClick={() => takePending()}>
        take
      </button>
    </div>
  );
}

describe("Ask context and buttons", () => {
  it("throws outside the provider", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<AskButton question="q" />)).toThrow(/useAsk must be used inside AskProvider/);
    spy.mockRestore();
  });

  it("AskButton opens the panel with a pending question that can be taken once", () => {
    render(
      <AskProvider>
        <AskButton question="How much on malaria?" label="Ask about malaria" />
        <AskState />
      </AskProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Ask about malaria" }));
    expect(screen.getByTestId("open")).toHaveTextContent("true");
    expect(screen.getByTestId("pending")).toHaveTextContent("How much on malaria?");
    fireEvent.click(screen.getByRole("button", { name: "take" }));
    expect(screen.getByTestId("pending")).toHaveTextContent("");
  });

  it("AskHeaderButton runs its onClick then opens without a question", () => {
    const onClick = vi.fn();
    render(
      <AskProvider>
        <AskHeaderButton onClick={onClick} label="Ask now" />
        <AskState />
      </AskProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Ask now" }));
    expect(onClick).toHaveBeenCalledOnce();
    expect(screen.getByTestId("open")).toHaveTextContent("true");
    expect(screen.getByTestId("pending")).toHaveTextContent("");
  });
});

describe("AskPanel", () => {
  it("is not rendered on the full-page /ask route", () => {
    nav.pathname = "/ask";
    const { container } = render(
      <AskProvider>
        <AskPanel />
      </AskProvider>,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("opens from the launcher, closes with Escape and the close button", () => {
    render(
      <AskProvider>
        <AskPanel />
        <AskState />
      </AskProvider>,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Ask AI: ask a question/ }));
    const dialog = screen.getByRole("dialog", { name: "Ask AI" });
    expect(within(dialog).getByTestId("ask-view")).toHaveTextContent("panel");
    expect(within(dialog).getByRole("link", { name: "Open full page" })).toHaveAttribute("href", "/ask");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByTestId("open")).toHaveTextContent("false");
    // Stays mounted (conversation survives) but hidden.
    expect(screen.getByRole("dialog", { hidden: true })).toHaveAttribute("aria-hidden", "true");

    fireEvent.click(screen.getByRole("button", { name: /Ask AI: ask a question/ }));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByTestId("open")).toHaveTextContent("false");
  });

  it("closes when the full-page link is followed", () => {
    render(
      <AskProvider>
        <AskPanel />
        <AskState />
      </AskProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /Ask AI: ask a question/ }));
    fireEvent.click(screen.getByRole("link", { name: "Open full page" }));
    expect(screen.getByTestId("open")).toHaveTextContent("false");
  });
});

describe("SiteHeader", () => {
  it("offers staff sign-in to visitors and toggles the mobile menu", () => {
    nav.pathname = "/explore";
    renderWithAuth(
      <AskProvider>
        <SiteHeader />
      </AskProvider>,
      { profile: null },
    );
    expect(screen.getAllByRole("link", { name: "Staff sign-in" })[0]).toHaveAttribute("href", "/sign-in");
    expect(screen.getAllByRole("link", { name: "Explore" })[0].className).toMatch(/font-semibold/);
    const menu = screen.getByRole("button", { name: "Menu" });
    expect(menu).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(menu);
    const mobile = document.getElementById("public-mobile-nav")!;
    expect(within(mobile).getAllByRole("link")).toHaveLength(7);
    fireEvent.click(within(mobile).getByRole("link", { name: "Reports" }));
    expect(document.getElementById("public-mobile-nav")).toBeNull();
  });

  it("links signed-in staff to their workspace", () => {
    renderWithAuth(
      <AskProvider>
        <SiteHeader />
      </AskProvider>,
      { profile: makeProfile("mda_user", { memberships: [membership("mda-a", "funding_submitter")] }) },
    );
    expect(screen.getByRole("link", { name: "My workspace" })).toHaveAttribute("href", "/mda");
  });

  it("the mobile Ask AI button closes nothing and opens Ask", () => {
    renderWithAuth(
      <AskProvider>
        <SiteHeader />
        <AskState />
      </AskProvider>,
      { profile: makeProfile("admin") },
    );
    expect(screen.getByRole("link", { name: "My workspace" })).toHaveAttribute("href", "/admin");
    fireEvent.click(screen.getAllByRole("button", { name: "Ask AI" })[0]);
    expect(screen.getByTestId("open")).toHaveTextContent("true");
  });
});

describe("BudgetBar and SharePill", () => {
  it("labels the bar and marks overspend", () => {
    const { container } = render(<BudgetBar budget={100} spent={150} maxBudget={200} label="Over budget" />);
    expect(screen.getByRole("img", { name: "Over budget" })).toBeInTheDocument();
    expect(container.querySelector("span[aria-hidden]")).not.toBeNull();
  });

  it("handles spending with no budget and a zero scale", () => {
    const { container } = render(<BudgetBar budget={null} spent={50} maxBudget={0} label="Spent only" />);
    expect(screen.getByRole("img", { name: "Spent only" })).toBeInTheDocument();
    expect(container.querySelector("span[aria-hidden]")).toBeNull();
  });

  it("formats share and flags low spending", () => {
    render(
      <>
        <SharePill share={0.1} flag />
        <SharePill share={null} />
      </>,
    );
    expect(screen.getByText("10.0%").className).toMatch(/pub-flag/);
    expect(screen.getByText("n/a")).toBeInTheDocument();
  });
});

describe("PageHero", () => {
  it("renders eyebrow, title and optional body", () => {
    const { rerender } = render(<PageHero eyebrow="Open data" title="Download the figures" />);
    expect(screen.getByRole("heading", { level: 1, name: "Download the figures" })).toBeInTheDocument();
    expect(screen.getByText("Open data")).toBeInTheDocument();
    rerender(
      <PageHero eyebrow="E" title="T">
        Body text
      </PageHero>,
    );
    expect(screen.getByText("Body text")).toBeInTheDocument();
  });
});

describe("motion primitives", () => {
  it("CountUp exposes the final value and shows n/a for missing", async () => {
    render(
      <PublicMotion>
        <CountUp value={2_500_000_000} kind="naira" />
        <CountUp value={0.42} kind="percent" />
        <CountUp value={1234} kind="integer" />
        <CountUp value={null} kind="naira" />
      </PublicMotion>,
    );
    expect(screen.getByLabelText("₦2.5bn")).toBeInTheDocument();
    expect(screen.getByLabelText("42.0%")).toBeInTheDocument();
    expect(screen.getByLabelText("1,234")).toBeInTheDocument();
    expect(screen.getByText("n/a")).toBeInTheDocument();
  });

  it("CountUp glides to a new value", async () => {
    const { rerender } = render(<CountUp value={10} kind="integer" />);
    rerender(<CountUp value={20} kind="integer" />);
    expect(screen.getByLabelText("20")).toBeInTheDocument();
  });

  it("renders GrowBar, Ring and Reveal", () => {
    const { container } = render(
      <Reveal delay={0.1} className="reveal">
        <GrowBar fraction={1.5} className="bar" />
        <Ring fraction={0.5} />
      </Reveal>,
    );
    expect(container.querySelector(".reveal")).not.toBeNull();
    expect(container.querySelector(".bar")).not.toBeNull();
    expect(container.querySelectorAll("circle")).toHaveLength(2);
  });
});

describe("Landing sections", () => {
  it("KpiTiles shows the headline figures", () => {
    render(
      <KpiTiles budget={1e9} spent={4e8} share={0.4} healthShare={0.12} periodShort="Jan–Jun 2026" mdaCount={9} year={2026} />,
    );
    expect(screen.getByText("2026 Health budget")).toBeInTheDocument();
    expect(screen.getByText("for 9 health MDAs")).toBeInTheDocument();
    expect(screen.getByText("Spent, Jan–Jun 2026")).toBeInTheDocument();
    expect(screen.getByText(/₦600(\.0)?m not yet spent/)).toBeInTheDocument();
  });

  it("KpiTiles copes with missing figures", () => {
    render(<KpiTiles budget={null} spent={null} share={null} healthShare={null} periodShort="Q1" mdaCount={0} year={2026} />);
    expect(screen.getByText(/n\/a not yet spent/)).toBeInTheDocument();
  });

  it("SpendingDonut lists slices with a budget and highlights on hover", () => {
    render(
      <SpendingDonut
        total={1e9}
        slices={[
          { cls: "personnel", budget: 6e8, spent: 3e8, share: 0.5 },
          { cls: "capital", budget: 4e8, spent: 1e8, share: 0.25 },
          { cls: "overhead", budget: 0, spent: 0, share: null },
        ]}
      />,
    );
    expect(screen.getByRole("img", { name: "Salaries 60.0%, Capital projects 40.0%" })).toBeInTheDocument();
    expect(screen.queryByText("Running costs")).toBeNull();
    const item = screen.getByText("Salaries").closest("li")!;
    fireEvent.mouseEnter(item);
    expect(item.className).toMatch(/shadow-md/);
    fireEvent.mouseLeave(item);
    expect(item.className).not.toMatch(/shadow-md/);
    const circle = document.querySelectorAll("circle")[1];
    fireEvent.mouseEnter(circle);
    fireEvent.mouseLeave(circle);
  });

  it("TopMdas ranks by share and leaves small budgets out", () => {
    const rows = [
      { code: "a", name: "Alpha Board", short: "ALPHA", budget: 5e8, spent: 4e8, share: 0.8 },
      { code: "b", name: "Beta Agency", short: "BETA", budget: 5e8, spent: 5e7, share: 0.1 },
      { code: "c", name: "Tiny Unit", short: "TINY", budget: 1e6, spent: 1e6, share: 1 },
      { code: "d", name: "No Share", short: "NOSHARE", budget: 5e8, spent: 0, share: null },
    ];
    render(<TopMdas rows={rows} quarter={2} />);
    const items = () => screen.getAllByRole("listitem").map((li) => li.textContent);
    expect(items()[0]).toContain("ALPHA");
    expect(screen.queryByText("TINY")).toBeNull();
    expect(screen.queryByText("NOSHARE")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Lowest releases" }));
    expect(screen.getByRole("tab", { name: "Lowest releases" })).toHaveAttribute("aria-selected", "true");
    expect(items()[0]).toContain("BETA");
    expect(screen.getByText("10.0%").className).toMatch(/pub-flag/);
  });

  it("YearColumns draws a column per year and marks the current one", () => {
    render(
      <YearColumns
        current={2026}
        years={[
          { year: 2025, budget: 1e9, spent: 9e8, share: 0.9 },
          { year: 2026, budget: 1.2e9, spent: 3e8, share: 0.25, partial: "Jan–Jun" },
        ]}
      />,
    );
    expect(screen.getByText("Jan–Dec")).toBeInTheDocument();
    expect(screen.getByText("Jan–Jun")).toBeInTheDocument();
    expect(screen.getByText("90.0% spent")).toBeInTheDocument();
    expect(screen.getByText("Spent, 2026", { exact: false })).toBeInTheDocument();
  });

  it("AskBand asks an example question or opens Ask", () => {
    render(
      <AskProvider>
        <AskBand />
        <AskState />
      </AskProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "How does this year compare with last year?" }));
    expect(screen.getByTestId("pending")).toHaveTextContent("How does this year compare with last year?");
    fireEvent.click(screen.getAllByRole("button", { name: /Ask AI/ }).at(-1)!);
    expect(screen.getByTestId("open")).toHaveTextContent("true");
  });
});

describe("KanoMap", () => {
  it("draws every LGA and tours names until the visitor interacts", () => {
    vi.useFakeTimers();
    render(<KanoMap className="map" />);
    expect(screen.getByRole("img", { name: /44 local government areas/ })).toBeInTheDocument();
    const paths = document.querySelectorAll("path[aria-label]");
    expect(paths).toHaveLength(KANO_LGAS.length);
    act(() => {
      vi.advanceTimersByTime(2600);
    });
    act(() => {
      vi.advanceTimersByTime(2200);
    });
    // A tour label is showing.
    expect(document.querySelector(".rounded-full.bg-white")).not.toBeNull();

    const municipal = document.querySelector('path[aria-label="Kano Municipal"]')!;
    fireEvent.mouseEnter(municipal);
    expect(screen.getByText("· state capital")).toBeInTheDocument();
    fireEvent.mouseLeave(municipal);
    expect(screen.queryByText("· state capital")).toBeNull();

    const first = paths[0];
    fireEvent.focus(first);
    expect(screen.getByText(KANO_LGAS[0].name, { selector: "div" })).toBeInTheDocument();
    fireEvent.blur(first);
    fireEvent.click(first);
    expect(screen.getByText(KANO_LGAS[0].name, { selector: "div" })).toBeInTheDocument();
    fireEvent.click(first);
    expect(screen.queryByText(KANO_LGAS[0].name, { selector: "div" })).toBeNull();
  });
});

describe("RevenueView", () => {
  const contributors = Array.from({ length: 10 }, (_, i) => ({
    label: `Fee line ${i + 1}`,
    mda: "PHCMB",
    amount: 10e6 - i * 1e6,
  }));

  it("summarises expected and collected revenue, and expands a source", () => {
    render(
      <RevenueView
        year={2026}
        periodShort="Jan–Jun 2026"
        expected={2e9}
        collected={5e8}
        share={0.25}
        composition={[
          { key: "federal", amount: 1.5e9 },
          { key: "fees", amount: 5e8 },
          { key: "donor", amount: 0 },
        ]}
        contributors={{ fees: contributors }}
        mdas={[
          {
            code: "m1",
            name: "Primary Health Care Management Board",
            short: "PHCMB",
            expected: 1e9,
            collected: 2e8,
            share: 0.2,
            parts: [
              { key: "federal", amount: 8e8 },
              { key: "fees", amount: 2e8 },
            ],
            top: [{ description: "BHCPF grant", amount: 8e8 }],
          },
          { code: "m2", name: "Empty MDA", short: "EMPTY", expected: null, collected: null, share: null, parts: [], top: [] },
        ]}
      />,
    );
    expect(screen.getByText("Expected in 2026")).toBeInTheDocument();
    expect(screen.getByText("25.0% of what was expected")).toBeInTheDocument();
    expect(screen.queryByText("Donors and partners")).toBeNull();
    expect(screen.getByText("BHCPF grant")).toBeInTheDocument();
    expect(screen.getByText("EMPTY")).toBeInTheDocument();

    const fees = screen.getByRole("button", { name: /Fees and charges/ });
    expect(fees).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(fees);
    expect(fees).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Fee line 1")).toBeInTheDocument();
    expect(screen.getByText(/\+ 2 smaller items/)).toBeInTheDocument();
    // Federal has no contributors: opens an empty list and closes fees.
    fireEvent.click(screen.getByRole("button", { name: /Federal government/ }));
    expect(fees).toHaveAttribute("aria-expanded", "false");
  });

  it("omits the composition card when there is none", () => {
    render(
      <RevenueView year={2025} periodShort="FY 2025" expected={null} collected={null} share={null} composition={[]} contributors={{}} mdas={[]} />,
    );
    expect(screen.queryByText("Where it is expected to come from")).toBeNull();
  });
});

describe("PhcView", () => {
  const reports: PhcReport[] = [
    {
      slug: "2025-Q4",
      year: 2025,
      quarter: 4,
      otherBudgetsSource: null,
      passThrough: 0,
      programmes: [{ key: "malaria", name: "Malaria", blurb: "Nets and drugs", b: 0, y: 0, others: [{ code: "x", name: "SMOH", amount: 5e7 }] }],
    },
    {
      slug: "2026-Q2",
      year: 2026,
      quarter: 2,
      otherBudgetsSource: "Approved budget 2026",
      passThrough: 1e6,
      programmes: [
        {
          key: "immunisation",
          name: "Immunisation",
          blurb: "Routine and campaigns",
          b: 4e8,
          y: 4e7,
          others: [
            { code: "o1", name: "SMOH", amount: 1e8 },
            { code: "o2", name: "HMB", amount: 9e7 },
            { code: "o3", name: "KHETFUND", amount: 8e7 },
            { code: "o4", name: "LGA", amount: 7e7 },
          ],
        },
        { key: "unknown_key" as PhcReport["programmes"][number]["key"], name: "Something else", blurb: "Misc", b: 0, y: 0 },
      ],
    },
  ];

  it("shows the latest report with funders and the PHC Board's spending", () => {
    render(
      <AskProvider>
        <PhcView reports={reports} />
        <AskState />
      </AskProvider>,
    );
    expect(screen.getByRole("tab", { name: "Jan–Jun 2026" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Immunisation")).toBeInTheDocument();
    expect(screen.getByText(/budgeted across 5 MDAs/)).toBeInTheDocument();
    expect(screen.getByText("+1 more")).toBeInTheDocument();
    expect(screen.getByText("10.0%").className).toMatch(/pub-flag/);
    expect(screen.getByText(/across all health MDAs and who funds it/)).toBeInTheDocument();
    expect(screen.getByText(/KHETFUND transfers to these programmes are not counted twice/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Ask AI about health programmes" }));
    expect(screen.getByTestId("pending")).toHaveTextContent(/immunisation, malaria and nutrition in Kano in 2026/);
  });

  it("switches to an earlier report", () => {
    render(
      <AskProvider>
        <PhcView reports={reports} />
      </AskProvider>,
    );
    fireEvent.click(screen.getByRole("tab", { name: "FY 2025" }));
    expect(screen.getByText("Malaria")).toBeInTheDocument();
    expect(screen.getByText("budgeted by the SMOH")).toBeInTheDocument();
    expect(screen.getByText(/Budgets across all MDAs are shown from 2026/)).toBeInTheDocument();
  });
});

describe("AskTableCard", () => {
  const spec = (rows: number, extra: Partial<AssistantTableInput> = {}): AssistantTableInput => ({
    title: "Health MDAs, Jan–Jun 2026",
    description: "Source: 2026 Q2 BIR",
    columns: [
      { key: "name", label: "MDA", format: "text" },
      { key: "budget", label: "Budget", format: "naira" },
      { key: "spent", label: "% spent", format: "spent" },
    ],
    rows: Array.from({ length: rows }, (_, i) => ({ name: `MDA number ${i + 1}`, budget: (i + 1) * 1e8, spent: i * 5 })),
    flagLowSpending: true,
    ...extra,
  });

  it("sorts by a column and cycles the sort", () => {
    render(<AskTableCard spec={spec(3)} />);
    const header = screen.getByRole("columnheader", { name: /Budget/ });
    expect(header).toHaveAttribute("aria-sort", "none");
    fireEvent.click(within(header).getByRole("button"));
    expect(header).toHaveAttribute("aria-sort", "descending");
    expect(screen.getAllByRole("row")[1]).toHaveTextContent("MDA number 3");
    fireEvent.click(within(header).getByRole("button"));
    expect(header).toHaveAttribute("aria-sort", "ascending");
    expect(screen.getAllByRole("row")[1]).toHaveTextContent("MDA number 1");
    fireEvent.click(within(header).getByRole("button"));
    expect(header).toHaveAttribute("aria-sort", "none");
    expect(screen.getByText("Below 25% of the budget spent")).toBeInTheDocument();
  });

  it("collapses long tables and shows the total row", () => {
    render(<AskTableCard spec={spec(14, { total: { name: "Total", budget: 1e10, spent: 40 }, flagLowSpending: false })} />);
    expect(screen.getAllByRole("row")).toHaveLength(1 + 10 + 1);
    fireEvent.click(screen.getByRole("button", { name: "Show all 14 rows" }));
    expect(screen.getAllByRole("row")).toHaveLength(1 + 14 + 1);
    fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    expect(screen.getByText("Total")).toBeInTheDocument();
    expect(screen.queryByText("Below 25% of the budget spent")).toBeNull();
  });

  it("downloads the table as CSV", () => {
    const createObjectURL = vi.fn(() => "blob:csv");
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<AskTableCard spec={spec(2, { description: undefined })} />);
    fireEvent.click(screen.getByRole("button", { name: /CSV/ }));
    expect(createObjectURL).toHaveBeenCalledOnce();
    expect(click).toHaveBeenCalledOnce();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:csv");
    click.mockRestore();
  });
});
