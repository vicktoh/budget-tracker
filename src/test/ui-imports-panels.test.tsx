import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DispositionBadge, ImportStatusBadge, ledgerLabel } from "@/components/imports/import-status";
import { MappingPanel } from "@/components/imports/mapping-panel";
import { QuestionsPanel } from "@/components/imports/questions-panel";
import { ReceiptPanel } from "@/components/imports/receipt-panel";
import { ReviewPanel } from "@/components/imports/review-panel";
import { SheetsPanel, type BatchAiView } from "@/components/imports/sheets-panel";
import type { ValueQuestionView } from "@/lib/imports/ai/actions";
import { makeBatch, makeRow } from "@/test/helpers/imports-e";
import { configure as configureRtl } from "@testing-library/react";

// Under a fully parallel suite run, async UI updates can exceed RTL's 1s default.
configureRtl({ asyncUtilTimeout: 5000 });

afterEach(() => cleanup());

describe("import status helpers", () => {
  it("labels batch statuses, dispositions and ledgers", () => {
    render(
      <div>
        <ImportStatusBadge status="needs_sheet" />
        <ImportStatusBadge status="completed" />
        <ImportStatusBadge status={"weird" as never} />
        <DispositionBadge disposition="blocked" />
        <DispositionBadge disposition="duplicate" />
      </div>,
    );
    expect(screen.getByText("Choose a sheet")).toBeInTheDocument();
    expect(screen.getByText("Completed")).toBeInTheDocument();
    expect(screen.getByText("weird")).toBeInTheDocument();
    expect(screen.getByText("Blocked")).toBeInTheDocument();
    expect(screen.getByText("Skipped")).toBeInTheDocument();
    expect(ledgerLabel("funding")).toBe("Funding entries (receipts)");
    expect(ledgerLabel("funding", false)).toBe("funding entry");
    expect(ledgerLabel("expenditure")).toBe("Expenditure entries (payments)");
    expect(ledgerLabel("expenditure", false)).toBe("expenditure entry");
  });
});

describe("ReceiptPanel", () => {
  it("shows committed totals and links each inserted entry", () => {
    render(
      <ReceiptPanel
        receipt={{
          ledger_type: "funding",
          inserted_count: 2,
          inserted_total: "1500.00",
          committed_at: "2026-11-02T09:00:00Z",
          plan_hash: "p",
          entries: [
            { row_id: "r1", source_row_number: 2, entry_id: "e1", public_id: "FND-1", amount: 1000 },
            { row_id: "r2", source_row_number: 3, entry_id: "e2", public_id: null, amount: "500" },
          ],
          not_inserted: { blocked: 1, duplicate: 2, excluded: 3 },
        }}
      />,
    );
    expect(screen.getByText(/Inserted 2 funding entries \(receipts\) totalling/)).toBeInTheDocument();
    expect(screen.getByText(/1 blocked, 2 skipped, 3 excluded/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "FND-1" })).toHaveAttribute("href", "/entries/funding/e1");
    expect(screen.getByRole("link", { name: "e2" })).toHaveAttribute("href", "/entries/funding/e2");
  });
});

const aiBase: BatchAiView = {
  configured: true,
  model: "gpt",
  calls_used: 0,
  calls_limit: 5,
  heuristics: null,
  classification: null,
  classification_error: null,
  mapping_suggestions: null,
};

describe("SheetsPanel", () => {
  it("lets the owner analyze and pick a sheet before analysis", () => {
    const onAnalyze = vi.fn();
    const onSelect = vi.fn();
    render(
      <SheetsPanel
        batch={makeBatch({
          status: "needs_sheet",
          sheet_name: null,
          sheets: [
            { name: "Payments", state: "visible", rowCount: 10 },
            { name: "Hidden", state: "hidden", rowCount: 1 },
          ],
        })}
        ai={aiBase}
        isOwner
        busy={false}
        onAnalyze={onAnalyze}
        onSelect={onSelect}
      />,
    );
    expect(screen.getByText("Choose the sheet to import")).toBeInTheDocument();
    expect(screen.getByText("(hidden)")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Analyze sheets with AI/ }));
    expect(onAnalyze).toHaveBeenCalled();
    const buttons = screen.getAllByRole("button", { name: "Use this sheet" });
    expect(buttons[1]).toBeDisabled(); // only one row
    fireEvent.click(buttons[0]);
    expect(onSelect).toHaveBeenCalledWith("Payments");
  });

  it("shows AI and keyword readings, destinations and warnings", () => {
    render(
      <SheetsPanel
        batch={makeBatch()}
        ai={{
          ...aiBase,
          calls_used: 5,
          heuristics: [
            { sheet_name: "Payments", kind: "expenditure_ledger", reason: "Has voucher column" },
            { sheet_name: "Budget", kind: "annual_budget", reason: "Has approved column" },
          ],
          classification: {
            sheets: [
              {
                sheet_name: "Budget",
                kind: "monthly_return",
                confidence: 0.82,
                rationale: "Looks monthly",
                evidence: ["Jan", "Feb"],
                fiscal_year: 2026,
                quarter: 2,
                months: [4, 5],
                mda_hint: "SMOH",
                overlaps_with: ["Payments"],
              },
            ],
            workbook_notes: ["Two sheets overlap"],
            model: "gpt",
            at: "now",
          },
          classification_error: "AI timed out once",
        }}
        isOwner
        busy={false}
        onAnalyze={vi.fn()}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByText("Workbook sheets")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Analyze again/ })).toBeDisabled();
    expect(screen.getByText("AI timed out once")).toBeInTheDocument();
    expect(screen.getByText("Two sheets overlap")).toBeInTheDocument();
    expect(screen.getByText("keyword check")).toBeInTheDocument();
    expect(screen.getByText(/AI · 82%/)).toBeInTheDocument();
    expect(screen.getByText(/keyword check says annual approved budget/)).toBeInTheDocument();
    expect(screen.getByText("Evidence: Jan · Feb")).toBeInTheDocument();
    expect(screen.getByText("SMOH · FY 2026 · Q2 · months 4, 5")).toBeInTheDocument();
    expect(screen.getByText(/importing both would double count/)).toBeInTheDocument();
    expect(screen.getByText(/Belongs in: Monthly expenditure tracking/)).toBeInTheDocument();
    expect(screen.getByText("Selected")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Use anyway" })).toBeInTheDocument();
  });

  it("hides owner controls for non-owners and explains keyword mode", () => {
    const { rerender } = render(
      <SheetsPanel batch={makeBatch()} ai={{ ...aiBase, configured: false }} isOwner busy={false} onAnalyze={vi.fn()} onSelect={vi.fn()} />,
    );
    expect(screen.getByRole("button", { name: /^Analyze sheets$/ })).toBeEnabled();
    expect(screen.getByText(/AI isn't configured/)).toBeInTheDocument();
    rerender(<SheetsPanel batch={makeBatch()} ai={aiBase} isOwner={false} busy={false} onAnalyze={vi.fn()} onSelect={vi.fn()} />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("MappingPanel", () => {
  const baseProps = {
    rows: [
      makeRow(),
      makeRow({ id: "row-2", raw: { Date: "04/05/2026", MDA: "", Amount: "20", Voucher: "PV-2" }, issues: [{ code: "date_convention_required", message: "x", severity: "blocker" }] }),
    ],
    permittedMdas: [{ id: "mda-a", name: "Ministry of Health" }],
    defaultChoices: { programme_area: [{ id: "pa-1", name: "PHC" }] },
    busy: false,
    aiConfigured: false,
    aiCallsLeft: 3,
    onSuggest: vi.fn(),
  };

  it("applies the edited mapping and options", () => {
    const onApply = vi.fn();
    render(
      <MappingPanel
        {...baseProps}
        batch={makeBatch({ status: "needs_mapping", sheet_name: "CSV", options: { default_mda_id: "mda-a" } })}
        onApply={onApply}
        aiSuggestions={null}
      />,
    );
    expect(screen.getByText(/the file/)).toBeInTheDocument();
    expect(screen.getByText(/Defaulted to Ministry of Health/)).toBeInTheDocument();
    expect(screen.getByText(/can't be read without this choice/)).toBeInTheDocument();
    expect(screen.getByText("e.g. 2026-05-04 · 04/05/2026")).toBeInTheDocument();
    const apply = screen.getByRole("button", { name: "Apply and check rows" });
    expect(apply).toBeDisabled();

    fireEvent.change(document.getElementById("map-expenditure_category")!, { target: { value: "Category" } });
    fireEvent.change(document.getElementById("map-mda")!, { target: { value: "" } });
    expect(screen.getByText(/Applies to all 2 rows/)).toBeInTheDocument();
    fireEvent.change(document.getElementById("date-convention")!, { target: { value: "dmy" } });
    fireEvent.change(screen.getByLabelText("Programme area for all rows"), { target: { value: "pa-1" } });
    fireEvent.change(screen.getByLabelText("Programme area for all rows"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Programme area for all rows"), { target: { value: "pa-1" } });
    fireEvent.change(document.getElementById("default-mda")!, { target: { value: "" } });
    fireEvent.click(apply);
    expect(onApply).toHaveBeenCalledWith(
      expect.objectContaining({ expenditure_category: "Category", transaction_date: "Date" }),
      { date_convention: "dmy", default_mda_id: null, field_defaults: { programme_area: "pa-1" } },
    );
    expect(onApply.mock.calls[0][0].mda).toBeUndefined();
  });

  it("offers AI suggestions and applies them to empty fields", () => {
    const onSuggest = vi.fn();
    const onApply = vi.fn();
    render(
      <MappingPanel
        {...baseProps}
        aiConfigured
        onSuggest={onSuggest}
        batch={makeBatch({ status: "needs_mapping" })}
        onApply={onApply}
        aiSuggestions={[
          { field: "expenditure_category", header: "Category", confidence: 0.9, reason: "Matches categories" },
          { field: "voucher_ref_no", header: null, confidence: 0, reason: "Nothing" },
        ]}
      />,
    );
    expect(screen.getByText(/sheet "Payments"/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Ask AI again/ }));
    expect(onSuggest).toHaveBeenCalled();
    expect(screen.getByText("AI: no column clearly holds this")).toBeInTheDocument();
    expect(screen.getByText(/90%/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Use AI suggestions for empty fields" }));
    expect(screen.queryByRole("button", { name: "Use AI suggestions for empty fields" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Apply and check rows" }));
    expect(onApply.mock.calls[0][0].expenditure_category).toBe("Category");
  });

  it("uses a single suggestion via its Use button and shows busy state", () => {
    const { rerender } = render(
      <MappingPanel
        {...baseProps}
        aiConfigured
        batch={makeBatch({ status: "needs_mapping" })}
        onApply={vi.fn()}
        aiSuggestions={[{ field: "expenditure_category", header: "Category", confidence: 0.5, reason: "r" }]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Use" }));
    expect((document.getElementById("map-expenditure_category") as HTMLSelectElement).value).toBe("Category");
    expect(screen.getByLabelText("Expenditure category for rows with a blank cell")).toBeInTheDocument();
    rerender(
      <MappingPanel {...baseProps} busy aiConfigured batch={makeBatch({ status: "needs_mapping" })} onApply={vi.fn()} aiSuggestions={null} />,
    );
    expect(screen.getByRole("button", { name: "Checking rows…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Suggest mapping with AI/ })).toBeDisabled();
  });
});

describe("QuestionsPanel", () => {
  const questions: ValueQuestionView[] = [
    {
      key: "q1",
      field: "programme_area",
      source_text: "Primary care",
      rows: 3,
      answer: undefined,
      options: [
        { id: "pa-1", name: "PHC", note: "primary" },
        { id: "pa-2", name: "Hospitals" },
      ],
      suggestion: { field: "programme_area", source_text: "Primary care", candidate_id: "pa-1", confidence: 0.77, reason: "Close match" },
    },
    {
      key: "q2",
      field: "mda",
      source_text: "Ministry",
      rows: 1,
      answer: null,
      options: [{ id: "mda-a", name: "SMOH" }],
      suggestion: { field: "mda", source_text: "Ministry", candidate_id: null, confidence: 0, reason: "Ambiguous" },
    },
    {
      key: "q3",
      field: "unknown_field" as never,
      source_text: "Thing",
      rows: 2,
      answer: "x-1",
      options: [{ id: "x-1", name: "Known" }],
      suggestion: null,
    },
  ];

  it("renders nothing without questions", () => {
    const { container } = render(
      <QuestionsPanel ledger="expenditure" questions={[]} aiConfigured aiCallsLeft={1} busy={false} onAnswer={vi.fn()} onSuggest={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("pre-fills suggestions and saves changed answers", () => {
    const onAnswer = vi.fn();
    const onSuggest = vi.fn();
    render(
      <QuestionsPanel ledger="expenditure" questions={questions} aiConfigured aiCallsLeft={1} busy={false} onAnswer={onAnswer} onSuggest={onSuggest} />,
    );
    expect(screen.getByText(/1 unanswered/)).toBeInTheDocument();
    expect(screen.getByText("AI: PHC · 77%")).toBeInTheDocument();
    expect(screen.getByText("AI: no clear match")).toBeInTheDocument();
    expect(screen.getByText("Answered: leave blocked")).toBeInTheDocument();
    expect(screen.getByText("Answered: Known")).toBeInTheDocument();
    expect(screen.getByText("(1 row)")).toBeInTheDocument();
    expect(screen.getByText("unknown_field:")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Suggest answers with AI/ }));
    expect(onSuggest).toHaveBeenCalled();

    const save = screen.getByRole("button", { name: /answers and re-check/ });
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Pre-fill AI suggestions" }));
    expect(screen.getByLabelText("Meaning of Primary care")).toHaveValue("pa-1");
    fireEvent.change(screen.getByLabelText("Meaning of Ministry"), { target: { value: "mda-a" } });
    fireEvent.change(screen.getByLabelText("Meaning of Thing"), { target: { value: "__decline__" } });
    fireEvent.click(screen.getByRole("button", { name: "Save 3 answers and re-check" }));
    expect(onAnswer).toHaveBeenCalledWith([
      { field: "programme_area", source_text: "Primary care", ref_id: "pa-1" },
      { field: "mda", source_text: "Ministry", ref_id: "mda-a" },
      { field: "unknown_field", source_text: "Thing", ref_id: null },
    ]);
  });

  it("shows all answered and busy label", () => {
    render(
      <QuestionsPanel ledger="funding" questions={[questions[1]]} aiConfigured={false} aiCallsLeft={0} busy onAnswer={vi.fn()} onSuggest={vi.fn()} />,
    );
    expect(screen.getByText(/All answered/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Re-checking rows…" })).toBeDisabled();
  });
});

describe("ReviewPanel", () => {
  const blockedRow = makeRow({
    id: "row-b",
    source_row_number: 3,
    disposition: "blocked",
    raw: { Date: "bad", MDA: "", Amount: "5", Voucher: "PV-2" },
    overrides: { Voucher: "PV-2b" },
    issues: [
      { code: "a", message: "Date unreadable", severity: "blocker" },
      { code: "b", message: "Amount small", severity: "warning" },
      { code: "c", message: "FYI", severity: "info" },
    ],
  });
  const eligibleRow = makeRow();
  const excludedRow = makeRow({ id: "row-x", source_row_number: 4, disposition: "excluded", user_excluded: true });

  const summary = {
    counts: { total: 3, eligible: 1, blocked: 1, duplicate: 0, excluded: 1 },
    eligible_total: "1000.00",
    eligible_with_warnings: 1,
    warning_count: 2,
    by_period: [{ period: "2026-Q2", count: 1, total: "1000.00" }],
    by_mda: [{ mda_id: "mda-a", count: 1, total: "1000.00" }, { mda_id: "mda-z", count: 0, total: "0" }],
  };

  function renderPanel(overrides: Partial<React.ComponentProps<typeof ReviewPanel>> = {}) {
    const props = {
      batch: makeBatch({
        summary: summary as never,
        options: { default_mda_id: "mda-a" },
        extraction: { blank_rows_skipped: 2, formula_only_rows_skipped: 1 },
      }),
      rows: [eligibleRow, blockedRow, excludedRow],
      labels: { "mda-a": "Ministry of Health" },
      busy: false,
      committing: false,
      online: true,
      isOwner: true,
      onUpdateRow: vi.fn(),
      onConfirm: vi.fn(),
      ...overrides,
    };
    render(<ReviewPanel {...props} />);
    return props;
  }

  it("starts on blocked rows, edits a row and saves overrides", () => {
    const props = renderPanel();
    expect(screen.getByText(/3 source rows, 2 blank, 1 empty template rows/)).toBeInTheDocument();
    expect(screen.getByText("2026 Q2")).toBeInTheDocument();
    expect(screen.getAllByText("Ministry of Health").length).toBeGreaterThan(0);
    expect(screen.getByText("mda-z")).toBeInTheDocument();
    expect(screen.getByText("Date unreadable")).toBeInTheDocument();
    expect(screen.getByText("(default MDA)")).toBeInTheDocument();
    expect(screen.getByText("edited")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Fix/ }));
    expect(screen.getByText("Original: bad")).toBeInTheDocument();
    const dateInput = screen.getByDisplayValue("bad");
    fireEvent.change(dateInput, { target: { value: "2026-05-05" } });
    fireEvent.change(screen.getByDisplayValue("PV-2b"), { target: { value: "PV-2" } });
    fireEvent.click(screen.getByRole("button", { name: "Save and re-check" }));
    expect(props.onUpdateRow).toHaveBeenCalledWith("row-b", { overrides: { Date: "2026-05-05" } });

    fireEvent.click(screen.getByRole("button", { name: /Fix/ }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText("Original: bad")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Exclude" }));
    expect(props.onUpdateRow).toHaveBeenCalledWith("row-b", { user_excluded: true });
  });

  it("switches tabs and includes excluded rows", () => {
    const props = renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: /Excluded/ }));
    fireEvent.click(screen.getByRole("button", { name: "Include" }));
    expect(props.onUpdateRow).toHaveBeenCalledWith("row-x", { user_excluded: false });
    fireEvent.click(screen.getByRole("tab", { name: /Skipped/ }));
    expect(screen.getByText("No rows in this view.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: /All/ }));
    expect(screen.getAllByRole("row").length).toBeGreaterThan(3);
  });

  it("requires warning acknowledgement before confirming", () => {
    const props = renderPanel();
    const confirm = screen.getByRole("button", { name: /Insert 1 expenditure entry totalling/ });
    expect(confirm).toBeDisabled();
    expect(screen.getByText(/2 warnings on/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox"));
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    expect(props.onConfirm).toHaveBeenCalledWith("plan-1");
  });

  it("explains offline and empty-ready states, and paginates", () => {
    const many = Array.from({ length: 55 }, (_, i) => makeRow({ id: `r${i}`, source_row_number: i + 2 }));
    renderPanel({
      online: false,
      rows: many,
      batch: makeBatch({ ledger_type: "funding", mapping: { transaction_date: "Date", amount: "Amount", reference_no: "Voucher" }, summary: { counts: { total: 55, eligible: 55, blocked: 0, duplicate: 0, excluded: 0 }, eligible_total: "10" } }),
    });
    expect(screen.getByText("Reconnect to confirm.")).toBeInTheDocument();
    expect(screen.getByText("Page 1 of 2")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Next"));
    expect(screen.getByText("Page 2 of 2")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Previous"));
    expect(screen.getByText("Page 1 of 2")).toBeInTheDocument();
    expect(screen.getByText(/Insert 55 funding entries/).closest("button")).toBeDisabled();
  });

  it("shows nothing-ready warning, committing label, and read-only for non-owners", () => {
    const { unmount } = render(
      <ReviewPanel
        batch={makeBatch({ summary: {} })}
        rows={[]}
        labels={{}}
        busy
        committing
        online
        isOwner
        onUpdateRow={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    expect(screen.getByText("Nothing is ready yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Inserting…" })).toBeDisabled();
    unmount();
    render(
      <ReviewPanel batch={makeBatch({ summary: {} })} rows={[]} labels={{}} busy committing={false} online isOwner onUpdateRow={vi.fn()} onConfirm={vi.fn()} />,
    );
    expect(screen.getByRole("button", { name: "Re-checking rows…" })).toBeInTheDocument();
    cleanup();
    render(
      <ReviewPanel batch={makeBatch({ status: "completed", summary: {} })} rows={[makeRow()]} labels={{}} busy={false} committing={false} online isOwner onUpdateRow={vi.fn()} onConfirm={vi.fn()} />,
    );
    expect(screen.queryByRole("button", { name: /Fix|Exclude|Insert/ })).toBeNull();
    const table = screen.getAllByRole("table").at(-1)!;
    expect(within(table).getByText("No issues")).toBeInTheDocument();
  });
});
