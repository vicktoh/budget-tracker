import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { UIMessage } from "ai";

const shiki = vi.hoisted(() => ({
  createHighlighter: vi.fn(),
}));

vi.mock("shiki", () => ({ createHighlighter: shiki.createHighlighter }));
vi.mock("streamdown", () => ({
  Streamdown: ({ children, className }: { children?: string; className?: string }) => (
    <div data-testid="streamdown" className={className}>
      {children}
    </div>
  ),
}));
vi.mock("@streamdown/cjk", () => ({ cjk: {} }));
vi.mock("@streamdown/code", () => ({ code: {} }));
vi.mock("@streamdown/math", () => ({ math: {} }));
vi.mock("@streamdown/mermaid", () => ({ mermaid: {} }));

import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockCopyButton,
  CodeBlockFilename,
  CodeBlockHeader,
  CodeBlockLanguageSelector,
  CodeBlockLanguageSelectorContent,
  CodeBlockLanguageSelectorItem,
  CodeBlockLanguageSelectorTrigger,
  CodeBlockLanguageSelectorValue,
  CodeBlockTitle,
  highlightCode,
} from "@/components/ai-elements/code-block";
import {
  Message,
  MessageAction,
  MessageActions,
  MessageBranch,
  MessageBranchContent,
  MessageBranchNext,
  MessageBranchPage,
  MessageBranchPrevious,
  MessageBranchSelector,
  MessageContent,
  MessageResponse,
  MessageToolbar,
} from "@/components/ai-elements/message";
import {
  Conversation,
  ConversationContent,
  ConversationDownload,
  ConversationEmptyState,
  ConversationScrollButton,
  messagesToMarkdown,
} from "@/components/ai-elements/conversation";
import { Tool, ToolContent, ToolHeader, ToolInput, ToolOutput, getStatusBadge } from "@/components/ai-elements/tool";
import { Shimmer } from "@/components/ai-elements/shimmer";
import { Suggestion, Suggestions } from "@/components/ai-elements/suggestion";
import { installDomPolyfills } from "./helpers/ui";
import { configure as configureRtl } from "@testing-library/react";

// Under a fully parallel suite run, async UI updates can exceed RTL's 1s default.
configureRtl({ asyncUtilTimeout: 5000 });

function fakeHighlighter() {
  return {
    getLoadedLanguages: () => ["json"],
    codeToTokens: (code: string) => ({
      bg: "#fff",
      fg: "#000",
      tokens: code.split("\n").map((line) =>
        line === ""
          ? []
          : [
              { content: line, color: "#111", fontStyle: 1 },
              { content: "!", color: "#222", fontStyle: 6, bgColor: "#eee" },
            ],
      ),
    }),
  };
}

beforeAll(() => {
  installDomPolyfills();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("CodeBlock", () => {
  it("shows raw code immediately, then highlighted tokens, and caches them", async () => {
    shiki.createHighlighter.mockResolvedValue(fakeHighlighter());
    const { container, rerender } = render(
      <CodeBlock code={'{"a":1}\n\nend'} language="json" showLineNumbers>
        <CodeBlockHeader>
          <CodeBlockTitle>
            <CodeBlockFilename>data.json</CodeBlockFilename>
          </CodeBlockTitle>
          <CodeBlockActions>
            <CodeBlockCopyButton />
          </CodeBlockActions>
        </CodeBlockHeader>
      </CodeBlock>,
    );
    expect(screen.getByText("data.json")).toBeInTheDocument();
    expect(container.querySelector("[data-language='json']")).not.toBeNull();
    expect(screen.getByText('{"a":1}')).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByText("!").length).toBe(2));
    const styled = screen.getAllByText("!")[0] as HTMLElement;
    expect(styled.style.fontWeight).toBe("bold");
    expect(styled.style.textDecoration).toBe("underline");
    expect((screen.getByText('{"a":1}') as HTMLElement).style.fontStyle).toBe("italic");

    // Cached synchronous path
    expect(highlightCode('{"a":1}\n\nend', "json")).not.toBeNull();
    // Different code triggers a fresh render path
    rerender(<CodeBlock code={"x".repeat(150)} language="json" />);
    await waitFor(() => expect(shiki.createHighlighter).toHaveBeenCalledTimes(1));
  });

  it("falls back to text for unloaded languages and logs highlighter failures", async () => {
    shiki.createHighlighter.mockResolvedValueOnce(fakeHighlighter());
    render(<CodeBlock code="print(1)" language="python" />);
    await waitFor(() => expect(screen.getByText("!")).toBeInTheDocument());

    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    shiki.createHighlighter.mockRejectedValueOnce(new Error("boom"));
    expect(highlightCode("x", "rust", () => {})).toBeNull();
    await waitFor(() => expect(err).toHaveBeenCalledWith("Failed to highlight code:", expect.any(Error)));
    err.mockRestore();
  });

  it("copies code to the clipboard and reports errors", async () => {
    shiki.createHighlighter.mockResolvedValue(fakeHighlighter());
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const onCopy = vi.fn();
    const onError = vi.fn();
    render(
      <CodeBlock code="copy me" language="json">
        <CodeBlockCopyButton onCopy={onCopy} onError={onError} timeout={10} aria-label="copy" />
      </CodeBlock>,
    );
    fireEvent.click(screen.getByRole("button", { name: "copy" }));
    await waitFor(() => expect(onCopy).toHaveBeenCalled());
    expect(writeText).toHaveBeenCalledWith("copy me");
    // Second click while "copied" is a no-op
    fireEvent.click(screen.getByRole("button", { name: "copy" }));
    await act(async () => {});
    expect(writeText).toHaveBeenCalledTimes(1);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    writeText.mockRejectedValueOnce(new Error("denied"));
    fireEvent.click(screen.getByRole("button", { name: "copy" }));
    await waitFor(() => expect(onError).toHaveBeenCalledWith(expect.any(Error)));

    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    fireEvent.click(screen.getByRole("button", { name: "copy" }));
    await waitFor(() =>
      expect(onError).toHaveBeenLastCalledWith(expect.objectContaining({ message: "Clipboard API not available" })),
    );
  });

  it("renders a language selector", () => {
    render(
      <CodeBlockLanguageSelector value="json" open>
        <CodeBlockLanguageSelectorTrigger>
          <CodeBlockLanguageSelectorValue />
        </CodeBlockLanguageSelectorTrigger>
        <CodeBlockLanguageSelectorContent>
          <CodeBlockLanguageSelectorItem value="json">JSON</CodeBlockLanguageSelectorItem>
        </CodeBlockLanguageSelectorContent>
      </CodeBlockLanguageSelector>,
    );
    expect(screen.getAllByText("JSON").length).toBeGreaterThan(0);
  });
});

describe("Message", () => {
  it("renders user/assistant messages with actions and a response", () => {
    const onClick = vi.fn();
    const { container } = render(
      <>
        <Message from="user">
          <MessageContent>Hi there</MessageContent>
        </Message>
        <Message from="assistant">
          <MessageContent>
            <MessageResponse>**Answer**</MessageResponse>
          </MessageContent>
          <MessageToolbar>
            <MessageActions>
              <MessageAction tooltip="Copy" onClick={onClick}>
                c
              </MessageAction>
              <MessageAction label="Retry">r</MessageAction>
            </MessageActions>
          </MessageToolbar>
        </Message>
      </>,
    );
    expect(container.querySelector(".is-user")).toHaveTextContent("Hi there");
    expect(container.querySelector(".is-assistant")).not.toBeNull();
    expect(screen.getByTestId("streamdown")).toHaveTextContent("**Answer**");
    fireEvent.click(screen.getByRole("button", { name: /Copy/ }));
    expect(onClick).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /Retry/ })).toBeInTheDocument();
  });

  it("navigates between branches and wraps around", () => {
    const onBranchChange = vi.fn();
    render(
      <MessageBranch onBranchChange={onBranchChange}>
        <MessageBranchContent>
          <div key="a">Branch A</div>
          <div key="b">Branch B</div>
        </MessageBranchContent>
        <MessageBranchSelector>
          <MessageBranchPrevious />
          <MessageBranchPage />
          <MessageBranchNext />
        </MessageBranchSelector>
      </MessageBranch>,
    );
    expect(screen.getByText("1 of 2")).toBeInTheDocument();
    expect(screen.getByText("Branch A").parentElement).toHaveClass("block");
    fireEvent.click(screen.getByRole("button", { name: "Next branch" }));
    expect(screen.getByText("2 of 2")).toBeInTheDocument();
    expect(screen.getByText("Branch B").parentElement).toHaveClass("block");
    fireEvent.click(screen.getByRole("button", { name: "Next branch" }));
    expect(screen.getByText("1 of 2")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Previous branch" }));
    expect(onBranchChange).toHaveBeenLastCalledWith(1);
    fireEvent.click(screen.getByRole("button", { name: "Previous branch" }));
    expect(onBranchChange).toHaveBeenLastCalledWith(0);
  });

  it("hides the selector for a single branch and throws outside MessageBranch", () => {
    render(
      <MessageBranch>
        <MessageBranchContent>
          <div key="only">Only</div>
        </MessageBranchContent>
        <MessageBranchSelector>
          <MessageBranchNext />
        </MessageBranchSelector>
      </MessageBranch>,
    );
    expect(screen.queryByRole("button", { name: "Next branch" })).toBeNull();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<MessageBranchPage />)).toThrow(/within MessageBranch/);
    spy.mockRestore();
  });
});

describe("Conversation", () => {
  const messages = [
    { id: "1", role: "user", parts: [{ type: "text", text: "Q?" }] },
    {
      id: "2",
      role: "assistant",
      parts: [
        { type: "text", text: "A" },
        { type: "reasoning", text: "hidden" },
        { type: "text", text: "!" },
      ],
    },
  ] as unknown as UIMessage[];

  it("converts messages to markdown", () => {
    expect(messagesToMarkdown(messages)).toBe("**User:** Q?\n\n**Assistant:** A!");
    expect(messagesToMarkdown(messages, (m, i) => `${i}:${m.id}`)).toBe("0:1\n\n1:2");
  });

  it("renders an empty state and downloads the transcript", () => {
    const createObjectURL = vi.fn(() => "blob:x");
    const revokeObjectURL = vi.fn();
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(
      <Conversation>
        <ConversationContent>
          <ConversationEmptyState icon={<span>icon</span>} />
          <ConversationEmptyState title="Custom" description="">
            <span>child override</span>
          </ConversationEmptyState>
        </ConversationContent>
        <ConversationDownload messages={messages} aria-label="download" filename="chat.md" />
        <ConversationScrollButton aria-label="scroll" />
      </Conversation>,
    );
    expect(screen.getByRole("log")).toBeInTheDocument();
    expect(screen.getByText("No messages yet")).toBeInTheDocument();
    expect(screen.getByText("Start a conversation to see messages here")).toBeInTheDocument();
    expect(screen.getByText("child override")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "download" }));
    expect(createObjectURL).toHaveBeenCalled();
    expect(clickSpy).toHaveBeenCalled();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:x");
    const scroll = screen.queryByRole("button", { name: "scroll" });
    if (scroll) fireEvent.click(scroll);
    clickSpy.mockRestore();
  });
});

describe("Tool", () => {
  it("renders header status, parameters and results", async () => {
    shiki.createHighlighter.mockResolvedValue(fakeHighlighter());
    render(
      <Tool defaultOpen>
        <ToolHeader type="tool-run-query" state="output-available" />
        <ToolContent>
          <ToolInput input={{ q: 1 }} />
          <ToolOutput output={{ rows: 2 }} errorText={undefined} />
          <ToolOutput output="raw string" errorText={undefined} />
          <ToolOutput output={<b>element</b>} errorText={undefined} />
          <ToolOutput output={undefined} errorText="It failed" />
          <ToolOutput output={undefined} errorText={undefined} />
        </ToolContent>
      </Tool>,
    );
    expect(screen.getByText("run-query")).toBeInTheDocument();
    expect(screen.getByText("Completed")).toBeInTheDocument();
    expect(screen.getByText("Parameters")).toBeInTheDocument();
    expect(screen.getAllByText("Result")).toHaveLength(3);
    expect(screen.getByText("Error")).toBeInTheDocument();
    expect(screen.getByText("It failed")).toBeInTheDocument();
    expect(screen.getByText("element")).toBeInTheDocument();
  });

  it("uses dynamic tool names and custom titles", () => {
    render(
      <Tool>
        <ToolHeader type="dynamic-tool" toolName="lookup" state="input-streaming" />
        <ToolHeader type="tool-x" state="output-error" title="Custom title" />
      </Tool>,
    );
    expect(screen.getByText("lookup")).toBeInTheDocument();
    expect(screen.getByText("Pending")).toBeInTheDocument();
    expect(screen.getByText("Custom title")).toBeInTheDocument();
    render(<>{getStatusBadge("approval-requested")}</>);
    expect(screen.getByText("Awaiting Approval")).toBeInTheDocument();
  });
});

describe("Shimmer and Suggestion", () => {
  it("renders shimmer text in the requested element", () => {
    const { container } = render(
      <>
        <Shimmer>Thinking…</Shimmer>
        <Shimmer as="span" duration={1} spread={3}>
          Loading
        </Shimmer>
      </>,
    );
    expect(container.querySelector("p")).toHaveTextContent("Thinking…");
    const span = container.querySelector("span") as HTMLElement;
    expect(span).toHaveTextContent("Loading");
    expect(span.style.getPropertyValue("--spread")).toBe("21px");
  });

  it("calls onClick with the suggestion text", () => {
    const onClick = vi.fn();
    render(
      <Suggestions>
        <Suggestion suggestion="Top MDAs" onClick={onClick} />
        <Suggestion suggestion="Other">Custom label</Suggestion>
      </Suggestions>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Top MDAs" }));
    expect(onClick).toHaveBeenCalledWith("Top MDAs");
    fireEvent.click(screen.getByRole("button", { name: "Custom label" }));
  });
});
