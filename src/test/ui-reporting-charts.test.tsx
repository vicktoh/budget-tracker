/**
 * Reporting chart primitives. recharts' ResponsiveContainer measures 0×0 in
 * jsdom, so it is replaced with a fixed-size pass-through that lets the real
 * charts lay out axes, bars and labels.
 */
import * as React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { installDomPolyfills } from "@/test/helpers/ui";

vi.mock("recharts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("recharts")>();
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactElement }) =>
      React.cloneElement(children as React.ReactElement<Record<string, unknown>>, {
        width: 800,
        height: 400,
      }),
  };
});

import { BudgetUtilizationBars } from "@/components/reporting/charts/budget-utilization-bars";
import { BulletPerformanceList } from "@/components/reporting/charts/bullet-performance-list";
import { DivergingVarianceChart } from "@/components/reporting/charts/diverging-variance-chart";
import { DonutShareChart } from "@/components/reporting/charts/donut-share-chart";
import { GroupedCompareChart } from "@/components/reporting/charts/grouped-compare-chart";
import { HorizontalBarReport } from "@/components/reporting/charts/horizontal-bar-report";
import { ProgressList } from "@/components/reporting/charts/progress-list";
import { QuarterlyTrendChart } from "@/components/reporting/charts/quarterly-trend-chart";
import { DeltaBadge, KpiTile } from "@/components/reporting/kpi-tile";
import { ReportStatStrip } from "@/components/reporting/report-stat-strip";
import { SignalChips } from "@/components/reporting/reports-hub/signal-chip";
import { ReportTable } from "@/components/reporting/reports/report-table";
import { PublisherSwitch } from "@/components/reporting/reports/cso/publisher-switch";
import { DEFAULT_PUBLISHER } from "@/lib/db/report-publishers";
import { configure as configureRtl } from "@testing-library/react";

// Under a fully parallel suite run, async UI updates can exceed RTL's 1s default.
configureRtl({ asyncUtilTimeout: 5000 });

beforeAll(() => installDomPolyfills());
afterEach(() => cleanup());

const longLabel = "Ministry of Health and Human Services Directorate of Planning";

describe("BudgetUtilizationBars", () => {
  it("shows the empty message without data", () => {
    render(<BudgetUtilizationBars data={[]} />);
    expect(screen.getByText("No approved budgets match the current filters.")).toBeInTheDocument();
  });

  it("draws one bar group per MDA and selects on click", () => {
    const onSelect = vi.fn();
    const { container } = render(
      <BudgetUtilizationBars
        data={[
          { id: "a", label: longLabel, budget: 1000, funding: 800, expenditure: 600 },
          { id: "b", label: "PHCMB", budget: 500, funding: 300, expenditure: 100 },
        ]}
        onSelect={onSelect}
        activeId="a"
      />,
    );
    expect(screen.getByText("Approved budget")).toBeInTheDocument();
    const bars = container.querySelectorAll(".recharts-bar-rectangle path, .recharts-rectangle");
    expect(bars.length).toBeGreaterThan(0);
    fireEvent.click(bars[0]);
    expect(onSelect).toHaveBeenCalledWith("a");
  });
});

describe("HorizontalBarReport", () => {
  it("shows the custom empty message", () => {
    render(<HorizontalBarReport data={[]} emptyMessage="Nothing here" />);
    expect(screen.getByText("Nothing here")).toBeInTheDocument();
  });

  it("renders bars and reports the clicked id", () => {
    const onSelect = vi.fn();
    const { container } = render(
      <HorizontalBarReport
        data={[
          { id: "x", label: longLabel, value: 5000 },
          { id: "y", label: "Drugs", value: 1200 },
        ]}
        onSelect={onSelect}
        activeId="y"
      />,
    );
    const bars = container.querySelectorAll(".recharts-rectangle");
    expect(bars.length).toBe(2);
    fireEvent.click(bars[0]);
    expect(onSelect).toHaveBeenCalledWith("x");
  });
});

describe("DivergingVarianceChart", () => {
  it("renders the empty state", () => {
    render(<DivergingVarianceChart data={[]} positiveName="Surplus" negativeName="Shortfall" />);
    expect(screen.getByText("No data for the current filters.")).toBeInTheDocument();
  });

  it("legends both directions and draws signed bars", () => {
    const { container } = render(
      <DivergingVarianceChart
        data={[
          { id: "1", label: longLabel, value: 400 },
          { id: "2", label: "PHCMB", value: -250 },
        ]}
        positiveName="Unallocated receipts"
        negativeName="Over-allocated"
      />,
    );
    expect(screen.getByText("Unallocated receipts (right)")).toBeInTheDocument();
    expect(screen.getByText("Over-allocated (left)")).toBeInTheDocument();
    expect(container.querySelectorAll(".recharts-rectangle").length).toBe(2);
  });
});

describe("GroupedCompareChart", () => {
  it("renders the empty state", () => {
    render(<GroupedCompareChart data={[]} primaryName="Budget" secondaryName="Actual" />);
    expect(screen.getByText(/No data/)).toBeInTheDocument();
  });

  it("renders paired bars with a legend", () => {
    const { container } = render(
      <GroupedCompareChart
        data={[
          { id: "1", label: longLabel, primary: 100, secondary: 60 },
          { id: "2", label: "Capital", primary: 50, secondary: 70 },
        ]}
        primaryName="Budget"
        secondaryName="Actual"
      />,
    );
    expect(screen.getAllByText("Budget").length).toBeGreaterThan(0);
    expect(container.querySelectorAll(".recharts-rectangle").length).toBe(4);
  });
});

describe("DonutShareChart", () => {
  it("renders the empty state when every value is zero", () => {
    render(<DonutShareChart data={[{ id: "a", label: "A", value: 0 }]} emptyMessage="No split" />);
    expect(screen.getByText("No split")).toBeInTheDocument();
  });

  it("renders slices, the centre label and a legend with shares", () => {
    render(
      <DonutShareChart
        data={[
          { id: "a", label: "Personnel", value: 75 },
          { id: "b", label: "Capital", value: 25, color: "#123456" },
        ]}
        centerValue="₦100"
        centerLabel="Total"
        formatValue={(value) => `₦${value}`}
      />,
    );
    expect(screen.getByText("₦100")).toBeInTheDocument();
    expect(screen.getByText("Personnel")).toBeInTheDocument();
    expect(screen.getAllByText(/75/).length).toBeGreaterThan(0);
  });
});

describe("QuarterlyTrendChart", () => {
  const rows = [1, 2, 3, 4].map((quarter) => ({
    quarter: quarter as 1 | 2 | 3 | 4,
    total_funding_amount: quarter * 100,
    total_expenditure_amount: quarter * 80,
  }));

  it("selects a quarter when its bar is clicked", () => {
    const onSelectQuarter = vi.fn();
    const { container } = render(
      <QuarterlyTrendChart data={rows} activeQuarter={2} onSelectQuarter={onSelectQuarter} />,
    );
    expect(screen.getAllByText("Q1").length).toBeGreaterThan(0);
    const bars = container.querySelectorAll(".recharts-rectangle");
    expect(bars.length).toBe(8);
    fireEvent.click(bars[2]);
    expect(onSelectQuarter).toHaveBeenCalled();
  });

  it("renders without a selection handler", () => {
    const { container } = render(<QuarterlyTrendChart data={rows} />);
    expect(container.querySelector(".recharts-wrapper")).not.toBeNull();
  });
});

describe("ProgressList", () => {
  it("renders the empty state", () => {
    render(<ProgressList items={[]} emptyMessage="Nothing yet" />);
    expect(screen.getByText("Nothing yet")).toBeInTheDocument();
  });

  it("renders static rows and clickable rows with clamped widths", () => {
    const onClick = vi.fn();
    const { container } = render(
      <ProgressList
        items={[
          { id: "a", label: "Drugs", valueLabel: "₦1m", ratio: 1.6, shareLabel: "60%" },
          { id: "b", label: "Travel", valueLabel: "₦0.4m", ratio: -0.2, onClick, active: true, color: "red" },
        ]}
      />,
    );
    expect(screen.getByText("60%")).toBeInTheDocument();
    const button = screen.getByRole("button", { name: /Travel/ });
    expect(button).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalled();
    const widths = Array.from(container.querySelectorAll<HTMLElement>(".rounded-full.h-full")).map(
      (bar) => bar.style.width,
    );
    expect(widths).toEqual(["100%", "0%"]);
  });
});

describe("BulletPerformanceList", () => {
  it("renders the empty message", () => {
    render(<BulletPerformanceList items={[]} emptyMessage="No lines" />);
    expect(screen.getByText("No lines")).toBeInTheDocument();
  });

  it("renders plan vs actual rows with a target tick", () => {
    render(
      <BulletPerformanceList
        items={[
          { id: "a", label: "Personnel", planLabel: "₦1m", actualLabel: "₦0.5m", ratio: 0.5 },
          { id: "b", label: "Capital", planLabel: "₦2m", actualLabel: "₦3m", ratio: 1.5 },
          { id: "c", label: "Overhead", planLabel: "₦1m", actualLabel: "—", ratio: null },
        ]}
        target={0.25}
        targetLabel="Q1 pro-rata"
      />,
    );
    expect(screen.getByText("Personnel")).toBeInTheDocument();
    expect(screen.getAllByText(/Q1 pro-rata/).length).toBeGreaterThan(0);
  });
});

describe("KpiTile and DeltaBadge", () => {
  it("renders value, helper, badge and a clamped progress bar", () => {
    render(
      <KpiTile
        label="Execution"
        value="42%"
        helper="FY 2026 · Q2"
        progress={1.4}
        progressLabel="of budget"
        badge={<DeltaBadge ratio={0.125} />}
      />,
    );
    expect(screen.getByText("Execution")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "100");
    expect(screen.getByText("of budget")).toBeInTheDocument();
    expect(screen.getByText(/▲ 12.5%/)).toBeInTheDocument();
  });

  it("omits the bar without progress and shows downward deltas", () => {
    render(<KpiTile label="Spend" value="₦1m" badge={<DeltaBadge ratio={-0.05} />} />);
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.getByText(/▼ 5.0%/)).toBeInTheDocument();
  });

  it("renders nothing for a missing delta", () => {
    const { container } = render(
      <>
        <DeltaBadge ratio={null} />
        <DeltaBadge ratio={Number.NaN} />
      </>,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe("ReportStatStrip", () => {
  it("renders every tone, badge and progress bar", () => {
    render(
      <ReportStatStrip
        eyebrow="Snapshot"
        title="At a glance"
        stats={[
          { label: "Strong", value: "1", helper: "h", tone: "strong", badge: "ok" },
          { label: "On track", value: "2", helper: "h", tone: "on_track", progress: 0.5, progressLabel: "half" },
          { label: "Investigate", value: "3", helper: "h", tone: "investigate" },
          { label: "Critical", value: "4", helper: "h", tone: "critical", progress: 2 },
          { label: "Default", value: "5", helper: "h", tone: "default" },
        ]}
      />,
    );
    expect(screen.getByText("At a glance")).toBeInTheDocument();
    expect(screen.getAllByRole("progressbar")).toHaveLength(2);
    expect(screen.getByText("ok")).toBeInTheDocument();
  });
});

describe("SignalChips", () => {
  it("renders one chip per signal and nothing when empty", () => {
    const { container, rerender } = render(<SignalChips signals={[]} />);
    expect(container).toBeEmptyDOMElement();
    rerender(
      <SignalChips
        signals={[
          { level: "strong", label: "On budget" },
          { level: "on_track", label: "Tracking" },
          { level: "investigate", label: "Check" },
          { level: "critical", label: "Overspent" },
        ]}
      />,
    );
    expect(screen.getByText("Overspent")).toBeInTheDocument();
    expect(screen.getByText("On budget")).toBeInTheDocument();
  });
});

describe("ReportTable", () => {
  it("renders caption, aligned columns and an emphasised total row", () => {
    render(
      <ReportTable
        caption="Table 9: Demo"
        columns={[
          { key: "name", header: "Name", render: (row: { name: string; amount: number }) => row.name },
          {
            key: "amount",
            header: "Amount",
            align: "right",
            render: (row: { name: string; amount: number }) => String(row.amount),
          },
        ]}
        rows={[
          { name: "Personnel", amount: 10 },
          { name: "Total", amount: 10 },
        ]}
        getRowKey={(row) => row.name}
        emphasizeLastRow
      />,
    );
    expect(screen.getByText("Table 9: Demo")).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Amount" })).toBeInTheDocument();
    expect(screen.getByText("Total").closest("tr")).toHaveClass("font-semibold");
  });

  it("renders without a caption", () => {
    render(
      <ReportTable
        columns={[{ key: "a", header: "A", render: (row: { a: string }) => row.a }]}
        rows={[{ a: "only" }]}
        getRowKey={(row) => row.a}
      />,
    );
    expect(screen.getByText("only").closest("tr")).not.toHaveClass("font-semibold");
  });
});

describe("PublisherSwitch", () => {
  it("hides with fewer than two publishers and switches otherwise", () => {
    const onChange = vi.fn();
    const { container, rerender } = render(
      <PublisherSwitch publishers={[DEFAULT_PUBLISHER]} value={DEFAULT_PUBLISHER.slug} onChange={onChange} />,
    );
    expect(container).toBeEmptyDOMElement();
    const other = { ...DEFAULT_PUBLISHER, slug: "other", name: "Other Network" };
    rerender(
      <PublisherSwitch publishers={[DEFAULT_PUBLISHER, other]} value={DEFAULT_PUBLISHER.slug} onChange={onChange} />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Other Network/ }));
    expect(onChange).toHaveBeenCalledWith("other");
  });
});
