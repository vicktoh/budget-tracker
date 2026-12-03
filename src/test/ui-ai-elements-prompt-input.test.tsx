import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as React from "react";
import {
  PromptInput,
  PromptInputActionAddAttachments,
  PromptInputActionAddScreenshot,
  PromptInputActionMenu,
  PromptInputActionMenuContent,
  PromptInputActionMenuItem,
  PromptInputActionMenuTrigger,
  PromptInputBody,
  PromptInputButton,
  PromptInputCommand,
  PromptInputCommandEmpty,
  PromptInputCommandGroup,
  PromptInputCommandInput,
  PromptInputCommandItem,
  PromptInputCommandList,
  PromptInputCommandSeparator,
  PromptInputFooter,
  PromptInputHeader,
  PromptInputHoverCard,
  PromptInputHoverCardContent,
  PromptInputHoverCardTrigger,
  PromptInputProvider,
  PromptInputSelect,
  PromptInputSelectContent,
  PromptInputSelectItem,
  PromptInputSelectTrigger,
  PromptInputSelectValue,
  PromptInputSubmit,
  PromptInputTab,
  PromptInputTabBody,
  PromptInputTabItem,
  PromptInputTabLabel,
  PromptInputTabsList,
  PromptInputTextarea,
  PromptInputTools,
  usePromptInputAttachments,
  usePromptInputController,
  usePromptInputReferencedSources,
  useProviderAttachments,
} from "@/components/ai-elements/prompt-input";
import { TooltipProvider } from "@/components/ai-elements/primitives/tooltip";
import { installDomPolyfills } from "./helpers/ui";
import { configure as configureRtl } from "@testing-library/react";

// Under a fully parallel suite run, async UI updates can exceed RTL's 1s default.
configureRtl({ asyncUtilTimeout: 5000 });

beforeAll(() => {
  installDomPolyfills();
  let n = 0;
  URL.createObjectURL = vi.fn(() => `blob:mock-${++n}`);
  URL.revokeObjectURL = vi.fn();
  // Blob URL conversion: fetch fails => original blob URL is kept.
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
});

afterEach(() => {
  cleanup();
});

function file(name: string, type: string, size = 10) {
  return new File(["x".repeat(size)], name, { type });
}

function AttachmentList() {
  const { files, remove, clear } = usePromptInputAttachments();
  return (
    <div>
      <ul>
        {files.map((f) => (
          <li key={f.id}>
            {f.filename}
            <button type="button" onClick={() => remove(f.id)}>
              remove {f.filename}
            </button>
          </li>
        ))}
      </ul>
      <span data-testid="count">{files.length}</span>
      <button type="button" onClick={() => clear()}>
        clear all
      </button>
    </div>
  );
}

function SourcesProbe() {
  const { sources, add, remove, clear } = usePromptInputReferencedSources();
  return (
    <div>
      <span data-testid="sources">{sources.map((s) => s.title).join(",")}</span>
      <button
        type="button"
        onClick={() =>
          add({ type: "source-document", sourceId: "s1", mediaType: "text/plain", title: "Doc A" })
        }
      >
        add source
      </button>
      <button
        type="button"
        onClick={() =>
          add([
            { type: "source-document", sourceId: "s2", mediaType: "text/plain", title: "Doc B" },
          ])
        }
      >
        add sources
      </button>
      <button type="button" onClick={() => sources[0] && remove(sources[0].id)}>
        remove first source
      </button>
      <button type="button" onClick={() => clear()}>
        clear sources
      </button>
    </div>
  );
}

function fileInput() {
  return screen.getByLabelText("Upload files") as HTMLInputElement;
}

function addFiles(files: File[]) {
  fireEvent.change(fileInput(), { target: { files } });
}

describe("PromptInput (self-managed)", () => {
  it("submits typed text and resets the form", async () => {
    const onSubmit = vi.fn();
    render(
      <PromptInput onSubmit={onSubmit}>
        <PromptInputBody>
          <PromptInputTextarea />
        </PromptInputBody>
        <PromptInputFooter>
          <PromptInputTools>
            <PromptInputButton>tool</PromptInputButton>
          </PromptInputTools>
          <PromptInputSubmit />
        </PromptInputFooter>
      </PromptInput>,
    );
    const textarea = screen.getByPlaceholderText("What would you like to know?") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "How much was spent?" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toEqual({ text: "How much was spent?", files: [] });
    expect(textarea.value).toBe("");
  });

  it("Enter submits, Shift+Enter does not, and a disabled submit blocks Enter", async () => {
    const onSubmit = vi.fn();
    const { rerender } = render(
      <PromptInput onSubmit={onSubmit}>
        <PromptInputTextarea placeholder="ask" />
        <PromptInputSubmit />
      </PromptInput>,
    );
    const textarea = screen.getByPlaceholderText("ask");
    // jsdom lacks requestSubmit on some versions; make it dispatch submit.
    const form = textarea.closest("form")!;
    form.requestSubmit = () => fireEvent.submit(form);
    fireEvent.change(textarea, { target: { value: "hello" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true });
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));

    rerender(
      <PromptInput onSubmit={onSubmit}>
        <PromptInputTextarea placeholder="ask" />
        <PromptInputSubmit disabled />
      </PromptInput>,
    );
    fireEvent.keyDown(screen.getByPlaceholderText("ask"), { key: "Enter" });
    await act(async () => {});
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("ignores Enter during IME composition and honours an external preventDefault", async () => {
    const onSubmit = vi.fn();
    const onKeyDown = vi.fn((e: React.KeyboardEvent) => {
      if (e.key === "x") e.preventDefault();
    });
    render(
      <PromptInput onSubmit={onSubmit}>
        <PromptInputTextarea placeholder="ask" onKeyDown={onKeyDown} />
      </PromptInput>,
    );
    const textarea = screen.getByPlaceholderText("ask");
    const form = textarea.closest("form")!;
    form.requestSubmit = vi.fn();
    fireEvent.compositionStart(textarea);
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(form.requestSubmit).not.toHaveBeenCalled();
    fireEvent.compositionEnd(textarea);
    fireEvent.keyDown(textarea, { key: "x" });
    expect(onKeyDown).toHaveBeenCalled();
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(form.requestSubmit).toHaveBeenCalledTimes(1);
  });

  it("adds files, removes the last with Backspace on an empty textarea, and submits files", async () => {
    const onSubmit = vi.fn();
    render(
      <PromptInput onSubmit={onSubmit} multiple>
        <PromptInputHeader>
          <AttachmentList />
        </PromptInputHeader>
        <PromptInputTextarea placeholder="ask" />
        <PromptInputSubmit />
      </PromptInput>,
    );
    addFiles([file("a.png", "image/png"), file("b.pdf", "application/pdf")]);
    expect(screen.getByTestId("count")).toHaveTextContent("2");
    fireEvent.keyDown(screen.getByPlaceholderText("ask"), { key: "Backspace" });
    expect(screen.getByTestId("count")).toHaveTextContent("1");
    expect(screen.queryByText("b.pdf")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    const message = onSubmit.mock.calls[0][0];
    expect(message.files).toHaveLength(1);
    expect(message.files[0]).toMatchObject({ filename: "a.png", mediaType: "image/png", type: "file" });
    expect(message.files[0].url).toMatch(/^blob:/);
    await waitFor(() => expect(screen.getByTestId("count")).toHaveTextContent("0"));
  });

  it("remove and clear attachments revoke object URLs", () => {
    render(
      <PromptInput onSubmit={vi.fn()}>
        <AttachmentList />
      </PromptInput>,
    );
    addFiles([file("a.png", "image/png"), file("c.png", "image/png")]);
    fireEvent.click(screen.getByRole("button", { name: "remove a.png" }));
    expect(screen.getByTestId("count")).toHaveTextContent("1");
    fireEvent.click(screen.getByRole("button", { name: "clear all" }));
    expect(screen.getByTestId("count")).toHaveTextContent("0");
    expect(URL.revokeObjectURL).toHaveBeenCalled();
  });

  it("reports accept, size and max-file errors", () => {
    const onError = vi.fn();
    render(
      <PromptInput onSubmit={vi.fn()} accept="image/*, application/pdf" maxFileSize={100} maxFiles={1} onError={onError}>
        <AttachmentList />
      </PromptInput>,
    );
    addFiles([file("a.txt", "text/plain")]);
    expect(onError).toHaveBeenLastCalledWith(expect.objectContaining({ code: "accept" }));
    addFiles([file("big.png", "image/png", 500)]);
    expect(onError).toHaveBeenLastCalledWith(expect.objectContaining({ code: "max_file_size" }));
    addFiles([file("a.png", "image/png"), file("b.pdf", "application/pdf")]);
    expect(onError).toHaveBeenLastCalledWith(expect.objectContaining({ code: "max_files" }));
    expect(screen.getByTestId("count")).toHaveTextContent("1");
  });

  it("pastes clipboard files as attachments", () => {
    render(
      <PromptInput onSubmit={vi.fn()}>
        <PromptInputTextarea placeholder="ask" />
        <AttachmentList />
      </PromptInput>,
    );
    const pasted = file("clip.png", "image/png");
    fireEvent.paste(screen.getByPlaceholderText("ask"), {
      clipboardData: {
        items: [
          { kind: "string", getAsFile: () => null },
          { kind: "file", getAsFile: () => pasted },
        ],
      },
    });
    expect(screen.getByText("clip.png")).toBeInTheDocument();
    fireEvent.paste(screen.getByPlaceholderText("ask"), { clipboardData: {} });
    expect(screen.getByTestId("count")).toHaveTextContent("1");
  });

  it("accepts files dropped on the form and, with globalDrop, on the document", () => {
    const { unmount } = render(
      <PromptInput onSubmit={vi.fn()}>
        <AttachmentList />
      </PromptInput>,
    );
    const form = document.querySelector("form")!;
    const dropped = file("drop.png", "image/png");
    fireEvent.dragOver(form, { dataTransfer: { types: ["Files"] } });
    fireEvent.drop(form, { dataTransfer: { types: ["Files"], files: [dropped] } });
    expect(screen.getByText("drop.png")).toBeInTheDocument();
    unmount();

    render(
      <PromptInput onSubmit={vi.fn()} globalDrop>
        <AttachmentList />
      </PromptInput>,
    );
    fireEvent.dragOver(document, { dataTransfer: { types: ["Files"] } });
    fireEvent.drop(document, { dataTransfer: { types: ["Files"], files: [file("g.png", "image/png")] } });
    expect(screen.getByText("g.png")).toBeInTheDocument();
  });

  it("keeps the input when an async onSubmit rejects", async () => {
    const onSubmit = vi.fn().mockRejectedValue(new Error("nope"));
    render(
      <PromptInput onSubmit={onSubmit}>
        <AttachmentList />
        <PromptInputSubmit />
      </PromptInput>,
    );
    addFiles([file("keep.png", "image/png")]);
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.getByTestId("count")).toHaveTextContent("1");
  });

  it("clears after an async onSubmit resolves", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <PromptInput onSubmit={onSubmit} syncHiddenInput>
        <AttachmentList />
        <PromptInputSubmit />
      </PromptInput>,
    );
    addFiles([file("go.png", "image/png")]);
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(screen.getByTestId("count")).toHaveTextContent("0"));
  });

  it("manages referenced sources locally", () => {
    render(
      <PromptInput onSubmit={vi.fn()}>
        <SourcesProbe />
      </PromptInput>,
    );
    fireEvent.click(screen.getByText("add source"));
    fireEvent.click(screen.getByText("add sources"));
    expect(screen.getByTestId("sources")).toHaveTextContent("Doc A,Doc B");
    fireEvent.click(screen.getByText("remove first source"));
    expect(screen.getByTestId("sources")).toHaveTextContent("Doc B");
    fireEvent.click(screen.getByText("clear sources"));
    expect(screen.getByTestId("sources")).toHaveTextContent("");
  });
});

describe("PromptInputProvider (lifted state)", () => {
  function ExternalControls() {
    const controller = usePromptInputController();
    const attachments = useProviderAttachments();
    return (
      <div>
        <span data-testid="value">{controller.textInput.value}</span>
        <button type="button" onClick={() => controller.textInput.setInput("preset")}>
          preset
        </button>
        <button type="button" onClick={() => attachments.add([file("ext.png", "image/png")])}>
          external add
        </button>
        <button type="button" onClick={() => attachments.add([])}>
          external add none
        </button>
        <button type="button" onClick={() => attachments.openFileDialog()}>
          open dialog
        </button>
        <span data-testid="provider-count">{attachments.files.length}</span>
        <button type="button" onClick={() => attachments.files[0] && attachments.remove(attachments.files[0].id)}>
          provider remove
        </button>
        <button type="button" onClick={() => attachments.clear()}>
          provider clear
        </button>
      </div>
    );
  }

  it("lifts text and attachments, submits provider text and clears it", async () => {
    const onSubmit = vi.fn();
    const { unmount } = render(
      <PromptInputProvider initialInput="start">
        <ExternalControls />
        <PromptInput onSubmit={onSubmit} accept="image/*" maxFiles={2} maxFileSize={100} onError={vi.fn()}>
          <PromptInputTextarea placeholder="ask" />
          <AttachmentList />
          <PromptInputSubmit />
        </PromptInput>
      </PromptInputProvider>,
    );
    expect(screen.getByTestId("value")).toHaveTextContent("start");
    fireEvent.change(screen.getByPlaceholderText("ask"), { target: { value: "typed" } });
    expect(screen.getByTestId("value")).toHaveTextContent("typed");
    fireEvent.click(screen.getByText("preset"));
    expect((screen.getByPlaceholderText("ask") as HTMLTextAreaElement).value).toBe("preset");

    fireEvent.click(screen.getByText("external add"));
    fireEvent.click(screen.getByText("external add none"));
    expect(screen.getByTestId("provider-count")).toHaveTextContent("1");

    const clickSpy = vi.spyOn(fileInput(), "click");
    fireEvent.click(screen.getByText("open dialog"));
    expect(clickSpy).toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0][0].text).toBe("preset");
    expect(onSubmit.mock.calls[0][0].files).toHaveLength(1);
    await waitFor(() => expect(screen.getByTestId("value")).toHaveTextContent(""));
    expect(screen.getByTestId("provider-count")).toHaveTextContent("0");
    unmount();
  });

  it("validates files added through the PromptInput when a provider is used", () => {
    const onError = vi.fn();
    render(
      <PromptInputProvider>
        <ExternalControls />
        <PromptInput onSubmit={vi.fn()} accept="image/png" maxFiles={1} maxFileSize={100} onError={onError}>
          <AttachmentList />
        </PromptInput>
      </PromptInputProvider>,
    );
    addFiles([file("a.txt", "text/plain")]);
    expect(onError).toHaveBeenLastCalledWith(expect.objectContaining({ code: "accept" }));
    addFiles([file("big.png", "image/png", 999)]);
    expect(onError).toHaveBeenLastCalledWith(expect.objectContaining({ code: "max_file_size" }));
    addFiles([file("a.png", "image/png"), file("b.png", "image/png")]);
    expect(onError).toHaveBeenLastCalledWith(expect.objectContaining({ code: "max_files" }));
    expect(screen.getByTestId("provider-count")).toHaveTextContent("1");
    fireEvent.click(screen.getByText("provider remove"));
    expect(screen.getByTestId("provider-count")).toHaveTextContent("0");
    fireEvent.click(screen.getByText("external add"));
    fireEvent.click(screen.getByText("provider clear"));
    expect(screen.getByTestId("provider-count")).toHaveTextContent("0");
  });

  it("hooks throw outside their providers", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const Bad = ({ hook }: { hook: () => unknown }) => {
      hook();
      return null;
    };
    expect(() => render(<Bad hook={usePromptInputController} />)).toThrow(/PromptInputProvider/);
    expect(() => render(<Bad hook={useProviderAttachments} />)).toThrow(/PromptInputProvider/);
    expect(() => render(<Bad hook={usePromptInputAttachments} />)).toThrow(/PromptInput/);
    expect(() => render(<Bad hook={usePromptInputReferencedSources} />)).toThrow(/LocalReferencedSources/);
    spy.mockRestore();
  });
});

describe("PromptInputSubmit", () => {
  it("shows a Stop button while streaming and calls onStop", () => {
    const onStop = vi.fn();
    const onClick = vi.fn();
    const { rerender } = render(<PromptInputSubmit status="streaming" onStop={onStop} onClick={onClick} />);
    const stop = screen.getByRole("button", { name: "Stop" });
    expect(stop).toHaveAttribute("type", "button");
    fireEvent.click(stop);
    expect(onStop).toHaveBeenCalled();
    expect(onClick).not.toHaveBeenCalled();

    rerender(<PromptInputSubmit status="submitted" />);
    expect(screen.getByRole("button", { name: "Stop" })).toHaveAttribute("type", "submit");
    rerender(<PromptInputSubmit status="error" onClick={onClick} />);
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(onClick).toHaveBeenCalled();
  });
});

describe("PromptInput chrome", () => {
  it("renders tooltip buttons, tabs, commands, selects and hover cards", () => {
    render(
      <TooltipProvider>
        <PromptInputButton tooltip="Plain tip">one</PromptInputButton>
        <PromptInputButton tooltip={{ content: "Rich tip", shortcut: "⌘K", side: "bottom" }}>
          <span>a</span>
          <span>b</span>
        </PromptInputButton>
        <PromptInputTabsList>
          <PromptInputTab>
            <PromptInputTabLabel>Recent</PromptInputTabLabel>
            <PromptInputTabBody>
              <PromptInputTabItem>Item one</PromptInputTabItem>
            </PromptInputTabBody>
          </PromptInputTab>
        </PromptInputTabsList>
        <PromptInputCommand>
          <PromptInputCommandInput placeholder="search cmd" />
          <PromptInputCommandList>
            <PromptInputCommandEmpty>None</PromptInputCommandEmpty>
            <PromptInputCommandGroup heading="Group">
              <PromptInputCommandItem>Cmd item</PromptInputCommandItem>
            </PromptInputCommandGroup>
            <PromptInputCommandSeparator />
          </PromptInputCommandList>
        </PromptInputCommand>
        <PromptInputSelect defaultValue="gpt" open>
          <PromptInputSelectTrigger>
            <PromptInputSelectValue />
          </PromptInputSelectTrigger>
          <PromptInputSelectContent>
            <PromptInputSelectItem value="gpt">Model G</PromptInputSelectItem>
          </PromptInputSelectContent>
        </PromptInputSelect>
        <PromptInputHoverCard open>
          <PromptInputHoverCardTrigger>hover me</PromptInputHoverCardTrigger>
          <PromptInputHoverCardContent>card body</PromptInputHoverCardContent>
        </PromptInputHoverCard>
      </TooltipProvider>,
    );
    expect(screen.getByText("Recent")).toBeInTheDocument();
    expect(screen.getByText("Item one")).toBeInTheDocument();
    expect(screen.getByText("Cmd item")).toBeInTheDocument();
    expect(screen.getByText("card body")).toBeInTheDocument();
    expect(screen.getAllByText("Model G").length).toBeGreaterThan(0);
    expect(screen.getByText("one")).toBeInTheDocument();
  });

  it("action menu opens the file dialog and captures screenshots", async () => {
    const track = { stop: vi.fn() };
    const getDisplayMedia = vi.fn().mockResolvedValue({ getTracks: () => [track] });
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getDisplayMedia } });
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    // jsdom video has 0x0 dimensions so capture returns null without adding.
    const origCreate = document.createElement.bind(document);
    const createSpy = vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
      const el = origCreate(tag);
      if (tag === "video") {
        Object.defineProperty(el, "srcObject", {
          set() {
            setTimeout(() => (el as HTMLVideoElement).onloadedmetadata?.(new Event("loadedmetadata")), 0);
          },
          get() {
            return null;
          },
          configurable: true,
        });
      }
      return el;
    }) as typeof document.createElement);
    const onSelectShot = vi.fn();

    render(
      <PromptInput onSubmit={vi.fn()}>
        <PromptInputActionMenu open>
          <PromptInputActionMenuTrigger />
          <PromptInputActionMenuContent>
            <PromptInputActionAddAttachments />
            <PromptInputActionAddScreenshot onSelect={onSelectShot} />
            <PromptInputActionMenuItem>Other</PromptInputActionMenuItem>
          </PromptInputActionMenuContent>
        </PromptInputActionMenu>
        <AttachmentList />
      </PromptInput>,
    );
    const clickSpy = vi.spyOn(fileInput(), "click").mockImplementation(() => {});
    fireEvent.click(screen.getByText("Add photos or files"));
    expect(clickSpy).toHaveBeenCalled();
    fireEvent.click(screen.getByText("Take screenshot"));
    await waitFor(() => expect(getDisplayMedia).toHaveBeenCalled());
    await waitFor(() => expect(track.stop).toHaveBeenCalled());
    expect(onSelectShot).toHaveBeenCalled();
    expect(playSpy).toHaveBeenCalled();
    expect(screen.getByTestId("count")).toHaveTextContent("0");
    createSpy.mockRestore();
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: undefined });
  });
});
