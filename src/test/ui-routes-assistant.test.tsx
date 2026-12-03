import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AssistantMessageParts, AssistantRoute, describeChatError } from "@/routes/assistant";
import type { AssistantUIMessage } from "@/lib/assistant/agent";
import { installDomPolyfills } from "@/test/helpers/ui";
import { configure as configureRtl } from "@testing-library/react";

// Under a fully parallel suite run, async UI updates can exceed RTL's 1s default.
configureRtl({ asyncUtilTimeout: 5000 });

const chat = vi.hoisted(() => ({
  state: {
    messages: [] as unknown[],
    status: "ready" as string,
    error: undefined as Error | undefined,
  },
  sendMessage: vi.fn(),
  stop: vi.fn(),
}));
vi.mock("@ai-sdk/react", () => ({
  useChat: () => ({ ...chat.state, sendMessage: chat.sendMessage, stop: chat.stop }),
}));

beforeAll(() => installDomPolyfills());
beforeEach(() => {
  chat.state = { messages: [], status: "ready", error: undefined };
  chat.sendMessage.mockReset();
});
afterEach(() => cleanup());

function msg(parts: unknown[], role = "assistant", id = "m1") {
  return { id, role, parts } as unknown as AssistantUIMessage;
}

describe("describeChatError", () => {
  it("prefers the JSON error field and falls back sensibly", () => {
    expect(describeChatError(new Error(JSON.stringify({ error: "Rate limited" })))).toBe("Rate limited");
    expect(describeChatError(new Error(JSON.stringify({ other: 1 })))).toBe('{"other":1}');
    expect(describeChatError(new Error("plain"))).toBe("plain");
    expect(describeChatError(new Error(""))).toBe("The assistant is unavailable right now.");
  });
});

describe("AssistantRoute", () => {
  it("shows suggestions on an empty chat and sends one", () => {
    render(<AssistantRoute />);
    expect(screen.getByText("Ask anything about the numbers")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Budget vs actual/ }));
    expect(chat.sendMessage).toHaveBeenCalledWith({ text: "Show budget vs actual by MDA for this fiscal year, with a chart." });
  });

  it("submits typed text, ignoring blanks", async () => {
    render(<AssistantRoute />);
    const textarea = screen.getByPlaceholderText("Ask about funding, expenditure, budgets…");
    fireEvent.change(textarea, { target: { value: "   " } });
    fireEvent.submit(textarea.closest("form")!);
    await new Promise((r) => setTimeout(r, 0));
    expect(chat.sendMessage).not.toHaveBeenCalled();
    fireEvent.change(textarea, { target: { value: "  Total spend?  " } });
    fireEvent.submit(textarea.closest("form")!);
    await waitFor(() => expect(chat.sendMessage).toHaveBeenCalledWith({ text: "Total spend?" }));
  });

  it("renders a conversation with thinking state and errors", () => {
    chat.state = {
      messages: [msg([{ type: "text", text: "How much?" }, { type: "file" }], "user", "u1")],
      status: "submitted",
      error: new Error(JSON.stringify({ error: "Quota exceeded" })),
    };
    render(<AssistantRoute />);
    expect(screen.getByText("How much?")).toBeInTheDocument();
    expect(screen.getByText("Looking at the data…")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Quota exceeded");
  });

  it("does not resend while generating", async () => {
    chat.state = { messages: [msg([{ type: "text", text: "Answer" }])], status: "streaming", error: undefined };
    render(<AssistantRoute />);
    expect(screen.queryByText("Looking at the data…")).toBeNull();
    const textarea = screen.getByPlaceholderText("Ask about funding, expenditure, budgets…");
    fireEvent.change(textarea, { target: { value: "more" } });
    fireEvent.submit(textarea.closest("form")!);
    await new Promise((r) => setTimeout(r, 0));
    expect(chat.sendMessage).not.toHaveBeenCalled();
  });
});

describe("AssistantMessageParts", () => {
  it("renders query, chart and metric tool states", () => {
    render(
      <div>
        <AssistantMessageParts
          message={msg([
            { type: "tool-queryDatabase", toolCallId: "q1", state: "input-streaming" },
            { type: "tool-queryDatabase", toolCallId: "q2", state: "input-available", input: { table: "mdas" } },
            { type: "tool-queryDatabase", toolCallId: "q3", state: "output-available", input: { table: "funding_entries" }, output: { rowCount: 1 } },
            { type: "tool-queryDatabase", toolCallId: "q4", state: "output-available", input: { table: "lgas" }, output: { matchingRows: 1200 } },
            { type: "tool-queryDatabase", toolCallId: "q5", state: "output-available", input: { table: "views" }, output: { error: "bad" } },
            { type: "tool-queryDatabase", toolCallId: "q6", state: "output-error", input: undefined },
            { type: "tool-queryDatabase", toolCallId: "q7", state: "output-available", input: { table: "x" }, output: {} },
            { type: "tool-renderChart", toolCallId: "c1", state: "input-streaming" },
            { type: "tool-renderChart", toolCallId: "c2", state: "output-error", errorText: "bad spec" },
            {
              type: "tool-renderChart",
              toolCallId: "c3",
              state: "output-available",
              input: { type: "bar", title: "Spend by MDA", xKey: "mda", series: [{ dataKey: "amount" }], data: [{ mda: "SMOH", amount: 10 }], valueFormat: "naira" },
            },
            { type: "tool-getOverview", toolCallId: "t1", state: "output-available" },
            { type: "tool-listExceptions", toolCallId: "t2", state: "output-error" },
            { type: "tool-mystery", toolCallId: "t3", state: "input-streaming" },
            { type: "step-start" },
          ])}
        />
      </div>,
    );
    expect(screen.getByText("Querying the database…")).toBeInTheDocument();
    expect(screen.getByText("Querying mdas…")).toBeInTheDocument();
    expect(screen.getByText(/Queried funding_entries · 1 row$/)).toBeInTheDocument();
    expect(screen.getByText(/Queried lgas · 1,200 rows/)).toBeInTheDocument();
    expect(screen.getByText(/Query on views failed/)).toBeInTheDocument();
    expect(screen.getByText(/A database query failed/)).toBeInTheDocument();
    expect(screen.getByText("Preparing chart…")).toBeInTheDocument();
    expect(screen.getByText("Could not render the chart: bad spec")).toBeInTheDocument();
    expect(screen.getByText("Spend by MDA")).toBeInTheDocument();
    expect(screen.getByText("Checked statewide overview")).toBeInTheDocument();
    expect(screen.getByText("Could not load reporting & funding exceptions")).toBeInTheDocument();
    expect(screen.getByText("Checking data…")).toBeInTheDocument();
  });
});
