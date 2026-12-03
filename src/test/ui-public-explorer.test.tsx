import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Explorer } from "@/components/public/explorer";
import { AskProvider, useAsk } from "@/components/public/ask-context";
import { explorerData } from "@/test/helpers/public-data-d";
import { installDomPolyfills } from "@/test/helpers/ui";
import { configure as configureRtl } from "@testing-library/react";

// Under a fully parallel suite run, async UI updates can exceed RTL's 1s default.
configureRtl({ asyncUtilTimeout: 5000 });

beforeAll(() => installDomPolyfills());
afterEach(() => cleanup());

let lastPending: string | null = null;
function PendingSpy() {
  const { pending, open } = useAsk();
  lastPending = pending;
  return <span data-testid="ask-open">{String(open)}</span>;
}

function renderExplorer(year = 2026, quarter = 2) {
  return render(
    <AskProvider>
      <Explorer data={explorerData()} initialYear={year} initialQuarter={quarter} />
      <PendingSpy />
    </AskProvider>,
  );
}

const radio = (group: string, name: RegExp | string) =>
  within(screen.getByRole("radiogroup", { name: group })).getByRole("radio", { name });

describe("public Explorer", () => {
  it("shows the sector headline and one row per MDA, largest budget first", () => {
    renderExplorer();
    expect(screen.getByText(/Health sector · all spending · January–June 2026/i)).toBeInTheDocument();
    expect(screen.getByText(/2 MDAs · bar length is the budget/)).toBeInTheDocument();
    const rows = screen.getAllByRole("button", { expanded: false });
    expect(rows[0]).toHaveTextContent("PHCMB");
    expect(rows[1]).toHaveTextContent("HMB");
    // HMB has spent 10% of its budget at Q2: flagged amber on mobile line.
    expect(screen.getByText(/below 25% spent/)).toBeInTheDocument();
  });

  it("re-sorts rows by share spent", () => {
    renderExplorer();
    fireEvent.change(screen.getByRole("combobox", { name: /sort/i }), { target: { value: "share" } });
    const rows = screen.getAllByRole("button", { expanded: false });
    expect(rows[0]).toHaveTextContent("PHCMB");
    fireEvent.change(screen.getByRole("combobox", { name: /sort/i }), { target: { value: "spent" } });
    expect(screen.getAllByRole("button", { expanded: false })[0]).toHaveTextContent("PHCMB");
  });

  it("expands a row with the class split, history and an Ask AI button", () => {
    renderExplorer();
    fireEvent.click(screen.getAllByRole("button", { expanded: false })[0]);
    expect(screen.getByText("By type of spending")).toBeInTheDocument();
    expect(screen.getByText(/Same point in other years/)).toBeInTheDocument();
    expect(screen.getByText("Includes donor funds")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Ask AI about PHCMB" }));
    expect(screen.getByTestId("ask-open")).toHaveTextContent("true");
    expect(lastPending).toMatch(/Primary Health Care Management Board's budget and spending in 2026/);
  });

  it("shows plain figures in the detail for a single spending type", () => {
    renderExplorer();
    fireEvent.click(screen.getByRole("button", { name: /Capital/ }));
    expect(screen.getByRole("button", { name: /Capital/ })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getAllByRole("button", { expanded: false })[0]);
    expect(screen.getByText("The figures")).toBeInTheDocument();
    expect(screen.getByText("Budget")).toBeInTheDocument();
  });

  it("tells the user when a class has nothing budgeted", () => {
    renderExplorer();
    fireEvent.click(screen.getByRole("button", { name: /Running costs/ }));
    expect(screen.getByText(/Nothing was budgeted or spent under running costs/)).toBeInTheDocument();
  });

  it("switches to quarter-only spending and notes missing quarter figures", () => {
    renderExplorer();
    fireEvent.click(radio("Spending", /In Q2 only/));
    expect(screen.getByText(/Q2 2026 only/)).toBeInTheDocument();
    expect(screen.getByText(/not printed for every row/)).toBeInTheDocument();
  });

  it("derives Q1 from the Q2 report and says so", () => {
    renderExplorer();
    fireEvent.click(screen.getByRole("button", { name: "Jan–Mar" }));
    expect(screen.getAllByText(/Worked out from the Kano State 2026 Q2/).length).toBeGreaterThan(0);
    expect(screen.getByText(/\(shown from Q2\)/)).toBeInTheDocument();
  });

  it("disables the programme lens for years without programme tables", () => {
    renderExplorer();
    fireEvent.click(radio("Look at spending by", "Programmes"));
    expect(screen.getByText("Immunisation programme")).toBeInTheDocument();
    // Choosing 2024 (no programme tables) drops back to MDAs.
    fireEvent.change(screen.getByRole("combobox", { name: /year/i }), { target: { value: "2024" } });
    expect(radio("Look at spending by", "Programmes")).toBeDisabled();
    expect(radio("Look at spending by", "MDAs")).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("button", { name: "Full year" })).toHaveAttribute("aria-pressed", "true");
  });

  it("explains when the chosen year has no breakdown for the lens", () => {
    renderExplorer(2024, 4);
    expect(radio("Look at spending by", "Programmes")).toBeDisabled();
    fireEvent.click(radio("Look at spending by", "Functions"));
    expect(screen.getByText("Hospital services")).toBeInTheDocument();
  });

  it("compares years with one dot per year and switches metric", () => {
    renderExplorer();
    fireEvent.click(radio("Show", "Compare years"));
    expect(screen.getByText("Health sector")).toBeInTheDocument();
    const dot = screen.getByRole("button", { name: /Primary Health Care Management Board, 2026: 60/ });
    fireEvent.mouseEnter(dot);
    expect(within(dot).getByText(/spent of/)).toBeInTheDocument();
    fireEvent.mouseLeave(dot);
    expect(screen.getByText(/thin vertical line marks 25% spent/)).toBeInTheDocument();

    fireEvent.click(radio("Compare", "Amount spent"));
    expect(screen.queryByText(/thin vertical line/)).toBeNull();
    fireEvent.click(radio("Compare", "Budget"));
    expect(screen.getByRole("button", { name: /Hospitals Management Board, 2026: ₦/ })).toBeInTheDocument();

    // Full-year point: only 2024 has it.
    fireEvent.click(screen.getByRole("button", { name: "Full year" }));
    expect(screen.getByText("Jan–Dec of each year:")).toBeInTheDocument();
    // Programmes have no full-year figures at all.
    fireEvent.click(radio("Look at spending by", "MDAs"));
    fireEvent.click(radio("Show", "Breakdown"));
    expect(screen.getByRole("button", { name: "Jan–Jun" })).toHaveAttribute("aria-pressed", "true");
  });

  it("notes when no year has a programme breakdown at the chosen point", () => {
    renderExplorer();
    fireEvent.click(radio("Look at spending by", "Programmes"));
    fireEvent.click(radio("Show", "Compare years"));
    fireEvent.click(screen.getByRole("button", { name: "Full year" }));
    expect(screen.getByText(/No published year has a programme breakdown at this point/)).toBeInTheDocument();
  });
});

vi.mock("next/navigation", () => ({ usePathname: () => "/explore" }));
