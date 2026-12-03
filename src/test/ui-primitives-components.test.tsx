import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { Pagination } from "@/components/ui/pagination";
import { Popover } from "@/components/ui/popover";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { Sheet } from "@/components/ui/sheet";
import { AlertDialog } from "@/components/ui/alert-dialog";
import { FileUpload } from "@/components/ui/file-upload";
import { DatePicker } from "@/components/ui/date-picker";
import { Switch } from "@/components/ui/switch";
import { Progress } from "@/components/ui/progress";
import { MiniBarChart } from "@/components/ui/chart";
import { Accordion, AccordionItem } from "@/components/ui/accordion";
import { FilterBar } from "@/components/ui/filter-bar";
import { ExportAction } from "@/components/ui/export-action";
import { Spinner } from "@/components/ui/spinner";
import { ButtonGroup, ButtonGroupSeparator, ButtonGroupText } from "@/components/ui/button-group";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  InputGroupText,
  InputGroupTextarea,
} from "@/components/ui/input-group";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@/components/ui/command";
import { ScrollArea, ScrollBar } from "@/components/ui/scroll-area";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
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

describe("Pagination", () => {
  function pageButtons() {
    return screen
      .getAllByRole("listitem")
      .map((li) => li.textContent);
  }

  it("renders nothing for a single page", () => {
    const { container } = render(<Pagination page={1} pageCount={1} onPageChange={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("lists all pages when few, and pages via prev/next/number", () => {
    const onPageChange = vi.fn();
    render(<Pagination page={2} pageCount={5} onPageChange={onPageChange} />);
    expect(pageButtons()).toEqual(["1", "2", "3", "4", "5"]);
    expect(screen.getByText("Page 2 of 5")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "2" })).toHaveAttribute("aria-current", "page");
    fireEvent.click(screen.getByRole("button", { name: "Previous page" }));
    expect(onPageChange).toHaveBeenLastCalledWith(1);
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(onPageChange).toHaveBeenLastCalledWith(3);
    fireEvent.click(screen.getByRole("button", { name: "5" }));
    expect(onPageChange).toHaveBeenLastCalledWith(5);
  });

  it("uses ellipses at the right, left, and both sides", () => {
    const { rerender } = render(<Pagination page={1} pageCount={20} onPageChange={vi.fn()} />);
    expect(pageButtons()).toEqual(["1", "2", "3", "4", "5", "…", "20"]);
    expect(screen.getByRole("button", { name: "Previous page" })).toBeDisabled();
    rerender(<Pagination page={20} pageCount={20} onPageChange={vi.fn()} />);
    expect(pageButtons()).toEqual(["1", "…", "16", "17", "18", "19", "20"]);
    expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
    rerender(<Pagination page={10} pageCount={20} onPageChange={vi.fn()} />);
    expect(pageButtons()).toEqual(["1", "…", "9", "10", "11", "…", "20"]);
  });
});

describe("Popover and DropdownMenu", () => {
  it("toggles a popover and closes on outside click and Escape", () => {
    render(
      <div>
        <span>outside</span>
        <Popover trigger="Open filters" align="end">
          <p>Popover body</p>
        </Popover>
        <Popover trigger="Centered" align="center">
          <p>Center body</p>
        </Popover>
      </div>,
    );
    const trigger = screen.getByRole("button", { name: "Open filters" });
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("dialog")).toHaveTextContent("Popover body");
    fireEvent.mouseDown(screen.getByRole("dialog"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByText("outside"));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(trigger);
    fireEvent.keyDown(document, { key: "Enter" });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Centered" }));
    expect(screen.getByRole("dialog").className).toContain("left-1/2");
  });

  it("opens a menu, runs an item and closes", () => {
    const onDelete = vi.fn();
    render(
      <div>
        <span>outside</span>
        <DropdownMenu trigger="Actions" align="start">
          <DropdownMenuLabel>Entry</DropdownMenuLabel>
          <DropdownMenuItem>Edit</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem destructive onClick={onDelete}>
            Delete
          </DropdownMenuItem>
        </DropdownMenu>
      </div>,
    );
    const trigger = screen.getByRole("button", { name: "Actions" });
    fireEvent.click(trigger);
    expect(screen.getByRole("menu")).toBeInTheDocument();
    expect(screen.getByRole("separator")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    expect(onDelete).toHaveBeenCalled();
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(trigger);
    fireEvent.mouseDown(screen.getByText("outside"));
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(trigger);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

describe("Dialog, Sheet and AlertDialog", () => {
  it("Dialog renders when open and closes via button and Escape", () => {
    const onOpenChange = vi.fn();
    const { rerender } = render(
      <Dialog open={false} onOpenChange={onOpenChange} title="Edit">
        body
      </Dialog>,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    rerender(
      <Dialog open onOpenChange={onOpenChange} title="Edit" description="Change values">
        <p>body</p>
        <DialogFooter>footer</DialogFooter>
      </Dialog>,
    );
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-describedby", "dialog-description");
    expect(screen.getByText("Change values")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close dialog" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    onOpenChange.mockClear();
    fireEvent.keyDown(document, { key: "a" });
    expect(onOpenChange).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    rerender(
      <Dialog open onOpenChange={onOpenChange} title="No desc">
        x
      </Dialog>,
    );
    expect(screen.getByRole("dialog")).not.toHaveAttribute("aria-describedby");
  });

  it("Sheet portals into body, locks scroll and closes from backdrop, button and Escape", () => {
    const onOpenChange = vi.fn();
    const { rerender, unmount } = render(
      <Sheet open onOpenChange={onOpenChange} title="Filters" description="Narrow results" side="left" footer={<span>foot</span>}>
        content
      </Sheet>,
    );
    expect(document.body.style.overflow).toBe("hidden");
    expect(screen.getByRole("dialog").className).toContain("mr-auto");
    expect(screen.getByText("Narrow results")).toBeInTheDocument();
    expect(screen.getByText("foot")).toBeInTheDocument();
    fireEvent.click(document.querySelector("[aria-hidden='true'].absolute")!);
    fireEvent.click(screen.getByRole("button", { name: "Close sheet" }));
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.keyDown(document, { key: "Tab" });
    expect(onOpenChange).toHaveBeenCalledTimes(3);
    rerender(
      <Sheet open={false} onOpenChange={onOpenChange} title="Filters">
        content
      </Sheet>,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body.style.overflow).toBe("");
    unmount();
  });

  it("AlertDialog confirms, cancels and shows loading", () => {
    const onConfirm = vi.fn();
    const onOpenChange = vi.fn();
    const { rerender } = render(
      <AlertDialog
        open
        onOpenChange={onOpenChange}
        onConfirm={onConfirm}
        title="Delete entry?"
        description="This cannot be undone."
        confirmLabel="Delete"
      />,
    );
    expect(screen.getByRole("alertdialog")).toHaveAttribute("aria-describedby", "alert-dialog-description");
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(onConfirm).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onOpenChange).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(document, { key: "x" });
    expect(onOpenChange).toHaveBeenCalledTimes(2);
    rerender(<AlertDialog open loading onOpenChange={onOpenChange} onConfirm={onConfirm} title="Delete entry?" />);
    expect(screen.getByRole("button", { name: "Working" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    rerender(<AlertDialog open={false} onOpenChange={onOpenChange} onConfirm={onConfirm} title="x" />);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

describe("Form controls", () => {
  it("RadioGroup reports the selected value and marks the checked item", () => {
    const onValueChange = vi.fn();
    render(
      <RadioGroup name="period" value="q1" onValueChange={onValueChange}>
        <RadioGroupItem value="q1" label="Quarter 1" description="Jan–Mar" />
        <RadioGroupItem value="q2" label="Quarter 2" />
      </RadioGroup>,
    );
    expect(screen.getByRole("radiogroup")).toBeInTheDocument();
    expect(screen.getByLabelText(/Quarter 1/)).toBeChecked();
    expect(screen.getByText("Jan–Mar")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/Quarter 2/));
    expect(onValueChange).toHaveBeenCalledWith("q2");
  });

  it("RadioGroupItem throws outside a RadioGroup", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<RadioGroupItem value="x" label="x" />)).toThrow(/inside a RadioGroup/);
    spy.mockRestore();
  });

  it("RadioGroup works without onValueChange", () => {
    render(
      <RadioGroup name="p">
        <RadioGroupItem value="a" label="A" />
      </RadioGroup>,
    );
    fireEvent.click(screen.getByLabelText("A"));
  });

  it("FileUpload shows the empty state, selected file, errors and clear", () => {
    const onChange = vi.fn();
    const onClear = vi.fn();
    const { rerender } = render(
      <FileUpload id="doc" label="Voucher" description="PDF up to 5MB" onChange={onChange} />,
    );
    expect(screen.getByText("Choose supporting file")).toBeInTheDocument();
    expect(screen.getByText("PDF up to 5MB")).toBeInTheDocument();
    const picked = new File(["x"], "v.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByLabelText("Voucher"), { target: { files: [picked] } });
    expect(onChange).toHaveBeenCalled();

    rerender(
      <FileUpload id="doc" label="Voucher" selectedFile={new File(["a".repeat(500)], "small.pdf", { type: "application/pdf" })} onClear={onClear} error="Too big" disabled />,
    );
    expect(screen.getByText("small.pdf")).toBeInTheDocument();
    expect(screen.getByText("application/pdf · 500 B")).toBeInTheDocument();
    expect(screen.getByText("Too big")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Remove file/ })).toBeDisabled();

    rerender(<FileUpload id="doc" label="Voucher" selectedFile={new File(["a".repeat(4096)], "kb.bin")} onClear={onClear} />);
    expect(screen.getByText("Unknown type · 4 KB")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Remove file/ }));
    expect(onClear).toHaveBeenCalled();

    const big = new File(["x"], "big.zip", { type: "application/zip" });
    Object.defineProperty(big, "size", { value: 3 * 1024 * 1024 });
    rerender(<FileUpload id="doc" label="Voucher" selectedFile={big} />);
    expect(screen.getByText("application/zip · 3.0 MB")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Voucher"), { target: { files: [] } });
  });

  it("DatePicker forwards value changes", () => {
    const onValueChange = vi.fn();
    const onChange = vi.fn();
    const ref = React.createRef<HTMLInputElement>();
    render(<DatePicker ref={ref} aria-label="Date" value="2026-01-01" onValueChange={onValueChange} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-02-03" } });
    expect(onValueChange).toHaveBeenCalledWith("2026-02-03");
    expect(onChange).toHaveBeenCalled();
    expect(ref.current?.type).toBe("date");
  });

  it("DatePicker works with no handlers", () => {
    render(<DatePicker aria-label="Date2" defaultValue="2026-01-01" />);
    fireEvent.change(screen.getByLabelText("Date2"), { target: { value: "2026-02-03" } });
  });

  it("Switch toggles its checked state", () => {
    const onCheckedChange = vi.fn();
    const { rerender } = render(<Switch checked={false} label="Email" onCheckedChange={onCheckedChange} />);
    const sw = screen.getByRole("switch", { name: "Email" });
    expect(sw).toHaveAttribute("aria-checked", "false");
    fireEvent.click(sw);
    expect(onCheckedChange).toHaveBeenCalledWith(true);
    rerender(<Switch checked label="Email" onCheckedChange={onCheckedChange} />);
    fireEvent.click(screen.getByRole("switch"));
    expect(onCheckedChange).toHaveBeenLastCalledWith(false);
    rerender(<Switch checked label="Email" />);
    fireEvent.click(screen.getByRole("switch"));
  });

  it("InputGroupAddon focuses the input unless a button is clicked", () => {
    const onClick = vi.fn();
    render(
      <InputGroup>
        <InputGroupInput aria-label="Search" />
        <InputGroupAddon align="inline-end">
          <InputGroupText>NGN</InputGroupText>
          <InputGroupButton size="icon-xs" onClick={onClick}>
            go
          </InputGroupButton>
        </InputGroupAddon>
        <InputGroupTextarea aria-label="Notes" />
      </InputGroup>,
    );
    fireEvent.click(screen.getByText("NGN"));
    expect(screen.getByLabelText("Search")).toHaveFocus();
    (document.activeElement as HTMLElement).blur();
    fireEvent.click(screen.getByRole("button", { name: "go" }));
    expect(onClick).toHaveBeenCalled();
    expect(screen.getByLabelText("Search")).not.toHaveFocus();
  });
});

describe("Display primitives", () => {
  it("Progress clamps its value and handles zero max", () => {
    const { rerender } = render(<Progress value={150} max={100} tone="red" label="Spend" />);
    const bar = screen.getByRole("progressbar", { name: "Spend" });
    expect(bar).toHaveAttribute("aria-valuenow", "100");
    expect((bar.firstChild as HTMLElement).style.width).toBe("100%");
    rerender(<Progress value={-5} max={0} />);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");
    expect((screen.getByRole("progressbar").firstChild as HTMLElement).style.width).toBe("0%");
  });

  it("MiniBarChart scales bars against the largest value", () => {
    const { container } = render(
      <MiniBarChart
        data={[
          { label: "Capital", value: 50, tone: "teal" },
          { label: "Recurrent", value: 25 },
        ]}
      />,
    );
    expect(screen.getByText("50%")).toBeInTheDocument();
    const bars = container.querySelectorAll<HTMLElement>(".rounded-full.h-full");
    expect(bars[0].style.width).toBe("100%");
    expect(bars[1].style.width).toBe("50%");
  });

  it("Accordion items render titles and honour defaultOpen", () => {
    const { container } = render(
      <Accordion>
        <AccordionItem title="Open one" defaultOpen>
          Body one
        </AccordionItem>
        <AccordionItem title="Closed one">Body two</AccordionItem>
      </Accordion>,
    );
    const details = container.querySelectorAll("details");
    expect(details[0]).toHaveAttribute("open");
    expect(details[1]).not.toHaveAttribute("open");
    expect(screen.getByText("Closed one")).toBeInTheDocument();
  });

  it("FilterBar, ExportAction, Spinner, ButtonGroup and Card render", () => {
    const onExport = vi.fn();
    render(
      <>
        <FilterBar>
          <span>extra</span>
        </FilterBar>
        <ExportAction onClick={onExport} />
        <ExportAction>Download CSV</ExportAction>
        <Spinner data-testid="spinner" />
        <ButtonGroup orientation="vertical">
          <ButtonGroupText>Label</ButtonGroupText>
          <ButtonGroupSeparator />
          <ButtonGroupText asChild>
            <span>asChild</span>
          </ButtonGroupText>
        </ButtonGroup>
        <Card>
          <CardHeader>
            <CardTitle>Title</CardTitle>
            <CardDescription>Desc</CardDescription>
          </CardHeader>
          <CardContent>Content</CardContent>
          <CardFooter>Footer</CardFooter>
        </Card>
      </>,
    );
    expect(screen.getByPlaceholderText(/Search by MDA/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Filters/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    expect(onExport).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Download CSV" })).toBeInTheDocument();
    expect(screen.getByRole("status", { name: /loading/i })).toBeInTheDocument();
    expect(screen.getByRole("group")).toHaveAttribute("data-orientation", "vertical");
    expect(screen.getByText("Footer")).toBeInTheDocument();
  });
});

describe("Radix and cmdk wrappers", () => {
  it("Command filters items and the dialog variant renders when open", () => {
    const onSelect = vi.fn();
    render(
      <>
        <Command>
          <CommandInput placeholder="Find" />
          <CommandList>
            <CommandEmpty>Nothing found</CommandEmpty>
            <CommandGroup heading="MDAs">
              <CommandItem onSelect={onSelect}>
                Health Board
                <CommandShortcut>⌘H</CommandShortcut>
              </CommandItem>
              <CommandItem>Finance</CommandItem>
            </CommandGroup>
            <CommandSeparator />
          </CommandList>
        </Command>
        <CommandDialog open>
          <CommandInput placeholder="Dialog find" />
        </CommandDialog>
      </>,
    );
    fireEvent.click(screen.getByText("Health Board"));
    expect(onSelect).toHaveBeenCalled();
    expect(screen.getByText("⌘H")).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText("Find"), { target: { value: "zzz" } });
    expect(screen.getByText("Nothing found")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Dialog find")).toBeInTheDocument();
  });

  it("ScrollArea, Collapsible and HoverCard render content", () => {
    render(
      <>
        <ScrollArea type="always" style={{ height: 50 }}>
          <p>Scrollable</p>
          <ScrollBar orientation="horizontal" />
        </ScrollArea>
        <Collapsible>
          <CollapsibleTrigger>Toggle</CollapsibleTrigger>
          <CollapsibleContent>Hidden details</CollapsibleContent>
        </Collapsible>
        <HoverCard open>
          <HoverCardTrigger>Hover</HoverCardTrigger>
          <HoverCardContent>Card text</HoverCardContent>
        </HoverCard>
      </>,
    );
    expect(screen.getByText("Scrollable")).toBeInTheDocument();
    expect(screen.queryByText("Hidden details")).toBeNull();
    fireEvent.click(screen.getByText("Toggle"));
    expect(screen.getByText("Hidden details")).toBeInTheDocument();
    expect(screen.getByText("Card text")).toBeInTheDocument();
  });
});
