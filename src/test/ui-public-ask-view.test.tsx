import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AskProvider, useAsk } from "@/components/public/ask-context";
import {
  AskView,
  replaceEmDashes,
  splitAnswer,
  stripExternalLinks,
  stripVisualPlaceholders,
} from "@/components/public/ask-view";
import { installDomPolyfills } from "@/test/helpers/ui";
import { configure as configureRtl } from "@testing-library/react";

// Under a fully parallel suite run, async UI updates can exceed RTL's 1s default.
configureRtl({ asyncUtilTimeout: 5000 });

type ChatState = {
  messages: Array<{ id: string; role: string; parts: Array<Record<string, unknown>> }>;
  status: string;
  error: Error | undefined;
};

const chat = vi.hoisted(() => ({
  state: { messages: [], status: "ready", error: undefined } as ChatState,
  sendMessage: vi.fn(),
  stop: vi.fn(),
  setMessages: vi.fn(),
  options: null as null | Record<string, unknown>,
}));

vi.mock("@ai-sdk/react", () => ({
  useChat: (options: Record<string, unknown>) => {
    chat.options = options;
    return { ...chat.state, sendMessage: chat.sendMessage, stop: chat.stop, setMessages: chat.setMessages };
  },
}));
vi.mock("ai", () => ({
  DefaultChatTransport: class {
    constructor(public opts: Record<string, unknown>) {}
  },
}));
vi.mock("next/script", () => ({
  default: ({ onReady }: { onReady?: () => void }) => (
    <button type="button" data-testid="script-ready" onClick={() => onReady?.()} />
  ),
}));
vi.mock("@/components/ai-elements/message", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ai-elements/message")>();
  return { ...actual, MessageResponse: ({ children }: { children: string }) => <p data-testid="md">{children}</p> };
});
vi.mock("@/components/assistant/chart-card", () => ({
  AssistantChartCard: ({ spec }: { spec: { title: string } }) => <div data-testid="chart">{spec.title}</div>,
}));

beforeAll(() => installDomPolyfills());
beforeEach(() => {
  chat.state = { messages: [], status: "ready", error: undefined };
  chat.sendMessage.mockReset();
  chat.stop.mockReset();
  chat.setMessages.mockReset();
  delete process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  delete (window as { turnstile?: unknown }).turnstile;
});
afterEach(() => cleanup());

function Asker({ q }: { q: string }) {
  const { ask } = useAsk();
  return (
    <button type="button" onClick={() => ask(q)}>
      ask-from-outside
    </button>
  );
}

function renderView(variant?: "page" | "panel") {
  return render(
    <AskProvider>
      <Asker q="Pending question?" />
      <AskView variant={variant} />
    </AskProvider>,
  );
}

const tableSpec = {
  title: "Top MDAs — 2026",
  description: "Source — BIR",
  columns: [
    { key: "n", label: "MDA", format: "text" },
    { key: "b", label: "Budget", format: "naira" },
  ],
  rows: [{ n: "PHCMB", b: 1e9 }],
  flagLowSpending: false,
};

describe("AskView text helpers", () => {
  it("strips external links but keeps site links", () => {
    expect(stripExternalLinks("See [the PDF](https://x.test/a.pdf) and https://evil.test now")).toBe("See the PDF and  now");
    expect(stripExternalLinks("[Explore](/explore)")).toBe("[Explore](/explore)");
  });
  it("drops visual placeholders", () => {
    expect(stripVisualPlaceholders("Intro\n[Table: MDAs]\nMore (see the chart below)")).toBe("Intro\nMore");
  });
  it("replaces em dashes", () => {
    expect(replaceEmDashes("A — B")).toBe("A, B");
    expect(replaceEmDashes("| x | — |")).toBe("| x | n/a |");
  });
  it("splits answers at complete markers and hides a partial one", () => {
    const counters = { table: 0, chart: 0 };
    expect(splitAnswer("One [[table]] two [[chart]] three [[tab", counters)).toEqual([
      { text: "One " },
      { visual: "table", index: 0 },
      { text: " two " },
      { visual: "chart", index: 0 },
      { text: " three " },
    ]);
    expect(counters).toEqual({ table: 1, chart: 1 });
  });
});

describe("AskView", () => {
  it("offers suggestions and sends one", () => {
    renderView();
    fireEvent.click(screen.getByRole("button", { name: /Compare health spending at mid-year/ }));
    expect(chat.sendMessage).toHaveBeenCalledWith({ text: "Compare health spending at mid-year from 2023 to 2026." });
    expect(screen.queryByRole("button", { name: /New conversation/ })).toBeNull();
  });

  it("sends a typed question through the prompt input", async () => {
    renderView("panel");
    const box = screen.getByPlaceholderText(/Ask about Kano's health budget/);
    fireEvent.change(box, { target: { value: "  What about malaria?  " } });
    await act(async () => {
      fireEvent.submit(box.closest("form")!);
    });
    expect(chat.sendMessage).toHaveBeenCalledWith({ text: "What about malaria?" });
  });

  it("sends a question queued from elsewhere on the site", () => {
    renderView();
    fireEvent.click(screen.getByRole("button", { name: "ask-from-outside" }));
    expect(chat.sendMessage).toHaveBeenCalledWith({ text: "Pending question?" });
  });

  it("does not send while busy and shows a thinking state", () => {
    chat.state = { messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "Hello?" }] }], status: "submitted", error: undefined };
    renderView();
    expect(screen.getByText("Hello?")).toBeInTheDocument();
    expect(screen.getByText("Reading the reports…")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "ask-from-outside" }));
    expect(chat.sendMessage).not.toHaveBeenCalled();
  });

  it("renders an answer with tables, charts and tool progress in order", () => {
    chat.state = {
      status: "ready",
      error: undefined,
      messages: [
        { id: "u1", role: "user", parts: [{ type: "text", text: "Show MDAs" }] },
        {
          id: "a1",
          role: "assistant",
          parts: [
            { type: "tool-getBreakdown", state: "output-available" },
            { type: "tool-getValue", state: "output-available" },
            { type: "tool-getValue", state: "output-available" },
            { type: "tool-compareYears", state: "output-error" },
            { type: "tool-somethingNew", state: "input-streaming" },
            { type: "tool-renderTable", state: "output-available", input: tableSpec },
            { type: "tool-renderChart", state: "input-available", input: { title: "Chart — one" } },
            { type: "tool-renderTable", state: "input-streaming", input: {} },
            { type: "tool-renderChart", state: "input-streaming", input: {} },
            { type: "text", text: "Here it is [[table]] and see https://x.test — done." },
            { type: "step-start" },
          ],
        },
      ],
    };
    renderView();
    expect(screen.getByText(/Checked the breakdown/)).toBeInTheDocument();
    expect(screen.getAllByText(/Checked the figures/)).toHaveLength(1);
    expect(screen.getByText(/Could not read earlier years/)).toBeInTheDocument();
    expect(screen.getByText("Reading the data…")).toBeInTheDocument();
    expect(screen.getByText("Top MDAs, 2026")).toBeInTheDocument();
    expect(screen.getByText("Source, BIR")).toBeInTheDocument();
    expect(screen.getByTestId("chart")).toHaveTextContent("Chart, one");
    expect(screen.getByText("Building a table…")).toBeInTheDocument();
    expect(screen.getByText("Drawing a chart…")).toBeInTheDocument();
    const md = screen.getAllByTestId("md").map((n) => n.textContent);
    expect(md).toEqual(["Here it is ", " and see, done."]);
  });

  it("starts a new conversation", () => {
    chat.state = { messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "Hi" }] }], status: "ready", error: undefined };
    renderView();
    fireEvent.click(screen.getByRole("button", { name: /New conversation/ }));
    expect(chat.stop).toHaveBeenCalled();
    expect(chat.setMessages).toHaveBeenCalledWith([]);
  });

  it("shows a server error message, or a generic one", () => {
    chat.state = { messages: [], status: "error", error: new Error(JSON.stringify({ error: "Too many questions" })) };
    const { unmount } = renderView();
    expect(screen.getByRole("alert")).toHaveTextContent("Too many questions");
    unmount();
    chat.state = { messages: [], status: "error", error: new Error("boom") };
    renderView();
    expect(screen.getByRole("alert")).toHaveTextContent(/assistant is unavailable/);
  });

  it("uses a Turnstile token when configured", () => {
    process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY = "site-key";
    renderView();
    const turnstile = {
      render: vi.fn(() => "widget-1"),
      reset: vi.fn(),
      getResponse: vi.fn(() => "tok"),
    };
    (window as { turnstile?: unknown }).turnstile = turnstile;
    fireEvent.click(screen.getByTestId("script-ready"));
    expect(turnstile.render).toHaveBeenCalledWith(expect.any(HTMLElement), expect.objectContaining({ sitekey: "site-key" }));
    const transport = (chat.options as { transport: { opts: { headers: () => Record<string, string> } } }).transport;
    expect(transport.opts.headers()).toEqual({ "x-turnstile-token": "tok" });
    (chat.options as { onFinish: () => void }).onFinish();
    expect(turnstile.reset).toHaveBeenCalledWith("widget-1");
  });

  it("sends no token header without Turnstile", () => {
    renderView();
    const transport = (chat.options as { transport: { opts: { headers: () => Record<string, string> } } }).transport;
    expect(transport.opts.headers()).toEqual({});
  });
});
