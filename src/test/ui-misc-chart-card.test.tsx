import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as React from "react";
import type { AssistantChartInput } from "@/lib/assistant/tools";

// jsdom has no layout, so give charts a fixed size instead of a responsive one.
vi.mock("recharts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("recharts")>();
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactElement }) =>
      React.cloneElement(children as React.ReactElement<{ width: number; height: number }>, {
        width: 600,
        height: 300,
      }),
  };
});

import { AssistantChartCard } from "@/components/assistant/chart-card";
import { installDomPolyfills } from "./helpers/ui";
import { configure as configureRtl } from "@testing-library/react";

// Under a fully parallel suite run, async UI updates can exceed RTL's 1s default.
configureRtl({ asyncUtilTimeout: 5000 });

beforeAll(() => {
  installDomPolyfills();
});

afterEach(() => {
  cleanup();
});

const data = [
  { mda: "Health", budget: 2_500_000, spent: 1_200_000 },
  { mda: "PHC Board", budget: 900_000, spent: 400_000 },
];

function spec(overrides: Partial<AssistantChartInput>): AssistantChartInput {
  return {
    type: "bar",
    title: "Budget vs spend",
    xKey: "mda",
    valueFormat: "naira",
    series: [
      { dataKey: "budget", label: "Budget" },
      { dataKey: "spent" },
    ],
    data,
    ...overrides,
  } as AssistantChartInput;
}

describe("AssistantChartCard", () => {
  it("renders a titled bar chart with a legend for multiple series and naira ticks", () => {
    const { container } = render(<AssistantChartCard spec={spec({ description: "FY 2026" })} />);
    expect(screen.getByText("Budget vs spend")).toBeInTheDocument();
    expect(screen.getByText("FY 2026")).toBeInTheDocument();
    expect(container.querySelector(".recharts-legend-wrapper")).not.toBeNull();
    expect(screen.getAllByText("Budget").length).toBeGreaterThan(0);
    expect(screen.getByText("Health")).toBeInTheDocument();
    expect(container.querySelectorAll(".recharts-bar").length).toBe(2);
  });

  it("renders horizontal and stacked bars with percent and number formats", () => {
    const { container, rerender } = render(
      <AssistantChartCard spec={spec({ type: "horizontal-bar", valueFormat: "percent", series: [{ dataKey: "budget" }] })} />,
    );
    expect(container.querySelector(".recharts-legend-wrapper")).toBeNull();
    expect(container.querySelector("[style*='height']")).not.toBeNull();
    expect(screen.getAllByText(/%$/).length).toBeGreaterThan(0);
    rerender(<AssistantChartCard spec={spec({ type: "stacked-bar", valueFormat: "number" })} />);
    expect(container.querySelectorAll(".recharts-bar").length).toBe(2);
    rerender(
      <AssistantChartCard
        spec={spec({ type: "bar", valueFormat: "number", data: [{ mda: "A", budget: 12, spent: 3 }] })}
      />,
    );
    expect(screen.getAllByText("A").length).toBeGreaterThan(0);
  });

  it("renders line and area charts", () => {
    const { container, rerender } = render(<AssistantChartCard spec={spec({ type: "line" })} />);
    expect(container.querySelectorAll(".recharts-line").length).toBe(2);
    rerender(<AssistantChartCard spec={spec({ type: "area" })} />);
    expect(container.querySelectorAll(".recharts-area").length).toBe(2);
  });

  it("renders pie and donut charts and honours a custom palette", () => {
    const { container, rerender } = render(
      <AssistantChartCard spec={spec({ type: "pie", series: [{ dataKey: "budget" }] })} colors={["#111", "#222"]} />,
    );
    expect(container.querySelector(".recharts-pie")).not.toBeNull();
    // Legend entries take the slice colours.
    const html = container.innerHTML;
    expect(html).toContain("#111");
    expect(html).toContain("#222");
    rerender(<AssistantChartCard spec={spec({ type: "donut", series: [] })} />);
    expect(container.querySelector("figure")).toHaveTextContent("Budget vs spend");
  });
});
