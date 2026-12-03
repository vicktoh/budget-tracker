"use client";

import * as React from "react";
import { PlusIcon } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/components/auth/auth-provider";
import { PageHeader } from "@/components/layout/page-header";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { getRoleLabel } from "@/lib/access";
import type { AppRole } from "@/lib/auth-types";
import {
  createListContact,
  deleteListContact,
  listListContacts,
  listRecentWhatsAppDeliveries,
  listUserContacts,
  updateListContact,
  type ListContactInput,
  type UserWhatsAppContact,
  type WhatsAppContactRow,
  type WhatsAppDeliveryRow,
} from "@/lib/db/whatsapp-contacts";
import { formatDateTime, formatDay } from "@/lib/notifications/format";
import {
  formatPhone,
  LIST_ROLE_LABELS,
  normalisePhone,
  REPORT_LABELS,
  type ListRole,
  type NotReached,
  type WhatsAppReport,
} from "@/lib/notifications/whatsapp";
import { supabase } from "@/lib/supabase";

type ChannelStatus = { mode: "off" | "dry_run" | "live"; credentials: boolean; webhook: boolean };

const MODE_LABELS: Record<ChannelStatus["mode"], string> = {
  off: "Off",
  dry_run: "Dry run",
  live: "Live",
};

const MODE_DESCRIPTIONS: Record<ChannelStatus["mode"], string> = {
  off: "Nothing is recorded or sent. Previews below still show who would receive what.",
  dry_run: "Scheduled jobs record each message with status 'dry run'. Nothing is sent.",
  live: "Scheduled jobs send messages.",
};

async function authHeader(): Promise<Record<string, string>> {
  const { data } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
  if (!data.session) throw new Error("Your session has expired. Sign in again.");
  return { Authorization: `Bearer ${data.session.access_token}` };
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Recipient dialog
// ---------------------------------------------------------------------------

type FormState = {
  list_role: ListRole;
  name: string;
  title: string;
  phone: string;
  consent_date: string;
  consent_note: string;
  executive_summary: boolean;
  quarter_published: boolean;
};

function emptyForm(): FormState {
  return {
    list_role: "commissioner",
    name: "",
    title: "",
    phone: "",
    consent_date: todayIso(),
    consent_note: "",
    executive_summary: true,
    quarter_published: true,
  };
}

function formFrom(contact: WhatsAppContactRow): FormState {
  return {
    list_role: (contact.list_role ?? "commissioner") as ListRole,
    name: contact.name ?? "",
    title: contact.title ?? "",
    phone: formatPhone(contact.phone_e164),
    consent_date: contact.consent_at.slice(0, 10),
    consent_note: contact.consent_note ?? "",
    executive_summary: contact.executive_summary,
    quarter_published: contact.quarter_published,
  };
}

function RecipientDialog({
  open,
  editing,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  editing: WhatsAppContactRow | null;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const { profile } = useAuth();
  const [form, setForm] = React.useState<FormState>(emptyForm);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (open) setForm(editing ? formFrom(editing) : emptyForm());
  }, [editing, open]);

  const phone = normalisePhone(form.phone);
  const valid = Boolean(form.name.trim() && phone && form.consent_date);
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((current) => ({ ...current, [key]: value }));

  const save = async () => {
    if (!supabase || !profile || !phone || !valid) return;
    setBusy(true);
    const input: ListContactInput = {
      list_role: form.list_role,
      name: form.name.trim(),
      title: form.title.trim() || null,
      phone_e164: phone,
      consent_at: new Date(`${form.consent_date}T12:00:00+01:00`).toISOString(),
      consent_note: form.consent_note.trim() || null,
      executive_summary: form.executive_summary,
      quarter_published: form.quarter_published,
    };
    try {
      if (editing) await updateListContact(supabase, editing.id, input);
      else await createListContact(supabase, input, profile.id);
      toast.success(editing ? "Recipient updated." : "Recipient added.");
      onOpenChange(false);
      onSaved();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not save the recipient.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      description="Commissioners and system admins do not need a platform account. Add someone only after they have agreed to receive WhatsApp messages."
      open={open}
      title={editing ? "Edit recipient" : "Add recipient"}
      onOpenChange={onOpenChange}
    >
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="wa-role">Role</FieldLabel>
          <Select id="wa-role" value={form.list_role} onChange={(event) => set("list_role", event.target.value as ListRole)}>
            <option value="commissioner">{LIST_ROLE_LABELS.commissioner}</option>
            <option value="system_admin">{LIST_ROLE_LABELS.system_admin}</option>
          </Select>
        </Field>
        <Field>
          <FieldLabel htmlFor="wa-name">Name</FieldLabel>
          <Input id="wa-name" value={form.name} onChange={(event) => set("name", event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="wa-title">Title (optional)</FieldLabel>
          <Input
            id="wa-title"
            placeholder="Commissioner for Health"
            value={form.title}
            onChange={(event) => set("title", event.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="wa-phone">WhatsApp number</FieldLabel>
          <Input
            id="wa-phone"
            inputMode="tel"
            placeholder="0803 123 4567"
            value={form.phone}
            onChange={(event) => set("phone", event.target.value)}
          />
          <FieldDescription>
            {form.phone.trim() && !phone ? "This is not a valid phone number." : phone ? formatPhone(phone) : "Nigerian numbers can be typed as 0803 123 4567."}
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="wa-consent-date">Date they agreed</FieldLabel>
          <Input
            id="wa-consent-date"
            max={todayIso()}
            type="date"
            value={form.consent_date}
            onChange={(event) => set("consent_date", event.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="wa-consent-note">How they agreed (optional)</FieldLabel>
          <Textarea
            id="wa-consent-note"
            placeholder="Agreed by phone with the PFM unit"
            rows={2}
            value={form.consent_note}
            onChange={(event) => set("consent_note", event.target.value)}
          />
        </Field>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">Reports</legend>
          <label className="flex items-center gap-3 text-sm">
            <Checkbox checked={form.executive_summary} onChange={(event) => set("executive_summary", event.target.checked)} />
            {REPORT_LABELS.executive_summary} (7th of each month, with PDF)
          </label>
          <label className="flex items-center gap-3 text-sm">
            <Checkbox checked={form.quarter_published} onChange={(event) => set("quarter_published", event.target.checked)} />
            {REPORT_LABELS.quarter_published}
          </label>
        </fieldset>
      </FieldGroup>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button disabled={!valid || busy} type="button" onClick={() => void save()}>
          {busy ? "Saving…" : editing ? "Save changes" : "Add recipient"}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Preview (dry run of the scheduled jobs)
// ---------------------------------------------------------------------------

type PreviewMessage = { to: string; label: string; phone: string; text: string };
type PreviewResult = {
  report: WhatsAppReport;
  messages: PreviewMessage[];
  notReached: NotReached[];
  note: string | null;
  error?: string;
};

const PREVIEW_ROUTES: Record<WhatsAppReport, string> = {
  executive_summary: "/api/notifications/executive-summary",
  monthly_reminder: "/api/notifications/monthly-reminders",
  quarter_published: "/api/notifications/quarter-published",
};

async function runPreview(report: WhatsAppReport, runDate: string): Promise<PreviewResult> {
  const response = await fetch(PREVIEW_ROUTES[report], {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(await authHeader()) },
    body: JSON.stringify({ dryRun: true, ...(runDate ? { runDate } : {}) }),
  });
  const json = await response.json();
  if (!response.ok) throw new Error(json.error ?? `Preview failed (${response.status})`);
  const whatsapp = json.whatsapp as { messages: PreviewMessage[]; notReached: NotReached[]; error?: string };
  let note: string | null = null;
  if (report === "quarter_published" && !json.report) {
    note = "No newly published quarter to announce on this date (only the latest period, within 14 days of publication).";
  }
  if (report === "monthly_reminder" && json.quarterPublished) {
    note = "This quarter is published, so no reminders are sent.";
  }
  return { report, messages: whatsapp.messages, notReached: whatsapp.notReached, note, error: whatsapp.error };
}

function PreviewCard() {
  const [runDate, setRunDate] = React.useState("");
  const [busy, setBusy] = React.useState<WhatsAppReport | null>(null);
  const [result, setResult] = React.useState<PreviewResult | null>(null);

  const preview = async (report: WhatsAppReport) => {
    setBusy(report);
    try {
      setResult(await runPreview(report, runDate));
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Preview failed.");
    } finally {
      setBusy(null);
    }
  };

  const grouped = React.useMemo(() => {
    if (!result) return [];
    const groups = new Map<string, PreviewMessage[]>();
    for (const message of result.messages) groups.set(message.text, [...(groups.get(message.text) ?? []), message]);
    return [...groups.entries()];
  }, [result]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Preview</CardTitle>
        <CardDescription>
          Runs a job as a dry run: shows who would receive which message on the date given. Nothing is recorded or sent.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end gap-3">
          <Field>
            <FieldLabel htmlFor="wa-preview-date">Run date</FieldLabel>
            <Input id="wa-preview-date" type="date" value={runDate} onChange={(event) => setRunDate(event.target.value)} />
          </Field>
          {(Object.keys(PREVIEW_ROUTES) as WhatsAppReport[]).map((report) => (
            <Button key={report} disabled={busy !== null} type="button" variant="outline" onClick={() => void preview(report)}>
              {busy === report ? "Running…" : REPORT_LABELS[report]}
            </Button>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">Empty date means today.</p>

        {result ? (
          <div className="flex flex-col gap-4">
            <h3 className="text-sm font-medium">
              {REPORT_LABELS[result.report]}: {result.messages.length} message{result.messages.length === 1 ? "" : "s"}
            </h3>
            {result.error ? (
              <Alert variant="warning">
                <AlertTitle>WhatsApp could not be planned</AlertTitle>
                <AlertDescription>{result.error}</AlertDescription>
              </Alert>
            ) : null}
            {result.note ? <p className="text-sm text-muted-foreground">{result.note}</p> : null}
            {grouped.map(([text, messages]) => (
              <div key={text} className="grid gap-3 rounded-md border p-3 md:grid-cols-[1fr_1.2fr]">
                <ul className="flex flex-col gap-1 text-sm">
                  {messages.map((message) => (
                    <li key={`${message.phone}-${message.to}`}>
                      <span className="font-medium">{message.to}</span>{" "}
                      <span className="text-muted-foreground">
                        {message.label} · {message.phone}
                      </span>
                    </li>
                  ))}
                </ul>
                <pre className="whitespace-pre-wrap rounded bg-muted p-3 font-sans text-sm">{text}</pre>
              </div>
            ))}
            {result.notReached.length ? (
              <div className="flex flex-col gap-2">
                <h4 className="text-sm font-medium">Not reached on WhatsApp ({result.notReached.length})</h4>
                <ul className="flex flex-col gap-1 text-sm text-muted-foreground">
                  {result.notReached.map((person, index) => (
                    <li key={`${person.name}-${index}`}>
                      <span className="text-foreground">{person.name}</span> ({person.label}): {person.reason}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

function contactStatus(contact: Pick<WhatsAppContactRow, "active" | "opted_out_at">) {
  if (contact.opted_out_at) return <Badge variant="rejected">Replied STOP {formatDay(contact.opted_out_at)}</Badge>;
  if (!contact.active) return <Badge variant="secondary">Deactivated</Badge>;
  return <Badge variant="approved">Active</Badge>;
}

export function AdminWhatsAppRoute() {
  const [status, setStatus] = React.useState<ChannelStatus | null>(null);
  const [listContacts, setListContacts] = React.useState<WhatsAppContactRow[] | null>(null);
  const [userContacts, setUserContacts] = React.useState<UserWhatsAppContact[] | null>(null);
  const [deliveries, setDeliveries] = React.useState<WhatsAppDeliveryRow[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<WhatsAppContactRow | null>(null);

  const load = React.useCallback(async () => {
    if (!supabase) return;
    try {
      const [list, users, recent] = await Promise.all([
        listListContacts(supabase),
        listUserContacts(supabase),
        listRecentWhatsAppDeliveries(supabase),
      ]);
      setListContacts(list);
      setUserContacts(users);
      setDeliveries(recent);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load WhatsApp recipients.");
    }
  }, []);

  React.useEffect(() => {
    void load();
    (async () => {
      try {
        const response = await fetch("/api/admin/whatsapp/status", { headers: await authHeader() });
        if (response.ok) setStatus(await response.json());
      } catch {
        // The status card says "unknown".
      }
    })();
  }, [load]);

  const setActive = async (contact: WhatsAppContactRow, active: boolean) => {
    if (!supabase) return;
    try {
      await updateListContact(supabase, contact.id, { active });
      toast.success(active ? "Recipient reactivated." : "Recipient deactivated. Nothing will be sent to them.");
      await load();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not update the recipient.");
    }
  };

  const remove = async (contact: WhatsAppContactRow) => {
    if (!supabase) return;
    if (!window.confirm(`Remove ${contact.name} from the WhatsApp list?`)) return;
    try {
      await deleteListContact(supabase, contact.id);
      toast.success("Recipient removed.");
      await load();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not remove the recipient.");
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="WhatsApp"
        description="Who receives reports on WhatsApp: Commissioners and system admins on the list below, and platform users who added their own number under Settings → Notifications."
      />

      {error ? (
        <Alert variant="warning">
          <AlertTitle>WhatsApp recipients could not be loaded</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Channel</CardTitle>
          <CardDescription>Set with WHATSAPP_MODE on the server. See docs/whatsapp.md.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2 text-sm">
          {status ? (
            <>
              <p>
                <Badge variant={status.mode === "live" ? "approved" : status.mode === "dry_run" ? "pending" : "secondary"}>
                  {MODE_LABELS[status.mode]}
                </Badge>{" "}
                {MODE_DESCRIPTIONS[status.mode]}
              </p>
              <p className="text-muted-foreground">
                Meta credentials: {status.credentials ? "set" : "not set"}. Webhook (STOP replies and delivery status):{" "}
                {status.webhook ? "set" : "not set"}.
              </p>
            </>
          ) : (
            <p className="text-muted-foreground">Status unknown.</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-4">
          <div className="flex flex-col gap-1.5">
            <CardTitle>Commissioners and system admins</CardTitle>
            <CardDescription>
              They receive the monthly executive summary and the quarter-published alert. Monthly reminders go to MDA
              submitters only.
            </CardDescription>
          </div>
          <Button
            size="sm"
            type="button"
            onClick={() => {
              setEditing(null);
              setDialogOpen(true);
            }}
          >
            <PlusIcon aria-hidden="true" /> Add recipient
          </Button>
        </CardHeader>
        <CardContent>
          {listContacts === null ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : listContacts.length === 0 ? (
            <p className="text-sm text-muted-foreground">No one is on the list yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Number</TableHead>
                  <TableHead>Agreed</TableHead>
                  <TableHead>Reports</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {listContacts.map((contact) => (
                  <TableRow key={contact.id}>
                    <TableCell>
                      <div className="font-medium">{contact.name}</div>
                      {contact.title ? <div className="text-xs text-muted-foreground">{contact.title}</div> : null}
                    </TableCell>
                    <TableCell>{contact.list_role ? LIST_ROLE_LABELS[contact.list_role] : "—"}</TableCell>
                    <TableCell className="whitespace-nowrap">{formatPhone(contact.phone_e164)}</TableCell>
                    <TableCell>
                      <div className="whitespace-nowrap">{formatDay(contact.consent_at)}</div>
                      {contact.consent_note ? <div className="text-xs text-muted-foreground">{contact.consent_note}</div> : null}
                    </TableCell>
                    <TableCell className="text-sm">
                      {[contact.executive_summary && "Executive summary", contact.quarter_published && "Quarter published"]
                        .filter(Boolean)
                        .join(", ") || "None"}
                    </TableCell>
                    <TableCell>{contactStatus(contact)}</TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1">
                        <Button
                          size="sm"
                          type="button"
                          variant="ghost"
                          onClick={() => {
                            setEditing(contact);
                            setDialogOpen(true);
                          }}
                        >
                          Edit
                        </Button>
                        <Button size="sm" type="button" variant="ghost" onClick={() => void setActive(contact, !contact.active)}>
                          {contact.active ? "Deactivate" : "Reactivate"}
                        </Button>
                        <Button size="sm" type="button" variant="ghost" onClick={() => void remove(contact)}>
                          Remove
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Platform users with a WhatsApp number</CardTitle>
          <CardDescription>Users add, change and remove their own number and choose their reports.</CardDescription>
        </CardHeader>
        <CardContent>
          {userContacts === null ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : userContacts.length === 0 ? (
            <p className="text-sm text-muted-foreground">No platform user has added a WhatsApp number yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Number</TableHead>
                  <TableHead>Agreed</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {userContacts.map((contact) => (
                  <TableRow key={contact.id}>
                    <TableCell className="font-medium">{contact.profile?.full_name ?? "—"}</TableCell>
                    <TableCell>{contact.profile ? getRoleLabel(contact.profile.role as AppRole) : "—"}</TableCell>
                    <TableCell className="whitespace-nowrap">{formatPhone(contact.phone_e164)}</TableCell>
                    <TableCell className="whitespace-nowrap">{formatDay(contact.consent_at)}</TableCell>
                    <TableCell>{contactStatus(contact)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <PreviewCard />

      <Card>
        <CardHeader>
          <CardTitle>Recent messages</CardTitle>
          <CardDescription>The last 30 WhatsApp messages recorded by the scheduled jobs, including dry runs.</CardDescription>
        </CardHeader>
        <CardContent>
          {deliveries === null ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : deliveries.length === 0 ? (
            <p className="text-sm text-muted-foreground">No WhatsApp messages recorded yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Recorded</TableHead>
                  <TableHead>Recipient</TableHead>
                  <TableHead>Report</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {deliveries.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="whitespace-nowrap">{formatDateTime(row.created_at)}</TableCell>
                    <TableCell>
                      <div>{row.recipient_name}</div>
                      <div className="text-xs text-muted-foreground">{formatPhone(row.phone_e164)}</div>
                    </TableCell>
                    <TableCell>{REPORT_LABELS[row.template_key]}</TableCell>
                    <TableCell>
                      <div>{row.status === "dry_run" ? "Dry run" : row.status}</div>
                      {row.error_message ? <div className="text-xs text-muted-foreground">{row.error_message}</div> : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <RecipientDialog editing={editing} open={dialogOpen} onOpenChange={setDialogOpen} onSaved={() => void load()} />
    </div>
  );
}
