import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ai-elements/primitives/dialog";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ai-elements/primitives/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ai-elements/primitives/select";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ai-elements/primitives/tooltip";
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

describe("ai-elements Radix primitives", () => {
  it("Dialog opens from its trigger and closes", () => {
    const onOpenChange = vi.fn();
    render(
      <Dialog onOpenChange={onOpenChange}>
        <DialogTrigger>Open</DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Dialog title</DialogTitle>
            <DialogDescription>Dialog description</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose>Done</DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>,
    );
    fireEvent.click(screen.getByText("Open"));
    expect(screen.getByRole("dialog")).toHaveTextContent("Dialog title");
    expect(screen.getByText("Dialog description")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Done"));
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  it("DropdownMenu renders items, checkbox/radio items and a sub menu", () => {
    const onCheckedChange = vi.fn();
    const onValueChange = vi.fn();
    render(
      <DropdownMenu open>
        <DropdownMenuTrigger>Menu</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuLabel inset>Label</DropdownMenuLabel>
          <DropdownMenuGroup>
            <DropdownMenuItem inset>
              Item
              <DropdownMenuShortcut>⌘I</DropdownMenuShortcut>
            </DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuCheckboxItem checked onCheckedChange={onCheckedChange}>
            Check
          </DropdownMenuCheckboxItem>
          <DropdownMenuRadioGroup value="a" onValueChange={onValueChange}>
            <DropdownMenuRadioItem value="a">Radio A</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="b">Radio B</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          <DropdownMenuSub open>
            <DropdownMenuSubTrigger inset>More</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuItem>Sub item</DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    expect(screen.getByText("Label")).toBeInTheDocument();
    expect(screen.getByText("⌘I")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Check" }));
    expect(onCheckedChange).toHaveBeenCalledWith(false);
  });

  it("DropdownMenu radio items report a selection", () => {
    const onValueChange = vi.fn();
    render(
      <DropdownMenu open>
        <DropdownMenuTrigger>Menu</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuRadioGroup value="a" onValueChange={onValueChange}>
            <DropdownMenuRadioItem value="a">Radio A</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="b">Radio B</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Radio B" }));
    expect(onValueChange).toHaveBeenCalledWith("b");
  });

  it("Select renders groups, labels and items when open", () => {
    render(
      <Select open defaultValue="q1">
        <SelectTrigger aria-label="Quarter">
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper">
          <SelectScrollUpButton />
          <SelectGroup>
            <SelectLabel>Quarters</SelectLabel>
            <SelectItem value="q1">Q1</SelectItem>
            <SelectSeparator />
            <SelectItem value="q2">Q2</SelectItem>
          </SelectGroup>
          <SelectScrollDownButton />
        </SelectContent>
      </Select>,
    );
    expect(screen.getByText("Quarters")).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Q2" })).toBeInTheDocument();
  });

  it("Tooltip shows its content when open", () => {
    render(
      <TooltipProvider>
        <Tooltip open>
          <TooltipTrigger>Hover</TooltipTrigger>
          <TooltipContent>Tip text</TooltipContent>
        </Tooltip>
      </TooltipProvider>,
    );
    expect(screen.getAllByText("Tip text").length).toBeGreaterThan(0);
  });
});
