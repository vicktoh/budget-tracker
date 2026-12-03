"use client";

import * as React from "react";
import { toast } from "sonner";
import { useAuth } from "@/components/auth/auth-provider";
import { PageHeader } from "@/components/layout/page-header";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { isMdaViewer } from "@/lib/access";
import type { AppRole } from "@/lib/auth-types";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  getNotificationPreferences,
  saveNotificationPreferences,
  type NotificationPreferences,
} from "@/lib/db/notification-preferences";
import {
  getOwnWhatsAppContact,
  removeOwnWhatsAppNumber,
  saveOwnWhatsAppNumber,
  type WhatsAppContactRow,
} from "@/lib/db/whatsapp-contacts";
import { formatDay } from "@/lib/notifications/format";
import { formatPhone, normalisePhone } from "@/lib/notifications/whatsapp";
import { supabase } from "@/lib/supabase";

type PreferenceKey = keyof NotificationPreferences;

type Option = { key: PreferenceKey; title: string; description: string };

function emailOptionsFor(role: AppRole, viewOnly: boolean): Option[] {
  const remarks: Option = {
    key: "entry_comment_emails",
    title: "Remarks on entries",
    description:
      role === "mda_user" || role === "facility_user"
        ? "When a Viewer or Admin comments on an entry from your MDA."
        : role === "reviewer"
          ? "When an MDA user replies on an entry you commented on, or comments on an entry no Viewer has replied to yet."
          : "When an MDA user replies on an entry you commented on.",
  };
  // MDA Viewers cannot enter data, so the "months with no entries" reminder is not for them.
  if (role === "mda_user" && viewOnly) return [remarks];
  if (role === "mda_user") {
    return [
      remarks,
      {
        key: "monthly_reminder_emails",
        title: "Monthly reminder",
        description: "On the 5th of each month, when your MDA has months in the current quarter with no entries.",
      },
    ];
  }
  if (role === "admin" || role === "reviewer") {
    return [
      remarks,
      {
        key: "executive_summary_emails",
        title: "Monthly executive summary",
        description:
          "On the 7th of each month: budget performance, MDAs falling behind and the Budget Implementation Report, with the full report attached as a PDF.",
      },
    ];
  }
  return [remarks];
}

const QUARTER_PUBLISHED: Option = {
  key: "whatsapp_quarter_published",
  title: "Quarter published",
  description: "When a quarter's Budget Implementation Report is published on kanohealthbudget.org, with the health sector's budget and spending.",
};

export function whatsAppOptionsFor(role: AppRole, viewOnly: boolean): Option[] {
  if (role === "admin" || role === "reviewer") {
    return [
      {
        key: "whatsapp_executive_summary",
        title: "Monthly executive summary",
        description: "On the 7th of each month: budget, releases, spending and MDAs falling behind, with the summary PDF.",
      },
      QUARTER_PUBLISHED,
    ];
  }
  if (role === "mda_user" && !viewOnly) {
    return [
      {
        key: "whatsapp_monthly_reminder",
        title: "Monthly reminder",
        description: "On the 5th of each month, when your MDA has months in the current quarter with no entries.",
      },
      QUARTER_PUBLISHED,
    ];
  }
  return [QUARTER_PUBLISHED];
}

function PreferenceList({
  options,
  preferences,
  saving,
  disabled,
  onToggle,
}: {
  options: Option[];
  preferences: NotificationPreferences;
  saving: PreferenceKey | null;
  disabled?: boolean;
  onToggle: (key: PreferenceKey, value: boolean) => void;
}) {
  return (
    <ul className="flex flex-col divide-y">
      {options.map((option) => (
        <li key={option.key} className="flex items-start justify-between gap-4 py-4 first:pt-0 last:pb-0">
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-sm font-medium" id={`pref-${option.key}`}>{option.title}</span>
            <span className="text-sm text-muted-foreground">{option.description}</span>
          </div>
          <Switch
            aria-labelledby={`pref-${option.key}`}
            checked={!disabled && preferences[option.key]}
            disabled={disabled || saving === option.key}
            onCheckedChange={(value) => onToggle(option.key, value)}
          />
        </li>
      ))}
    </ul>
  );
}

function WhatsAppNumberForm({
  initial,
  submitLabel,
  onSave,
  onCancel,
}: {
  initial: string;
  submitLabel: string;
  onSave: (phone: string) => Promise<void>;
  onCancel?: () => void;
}) {
  const [value, setValue] = React.useState(initial);
  const [consent, setConsent] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const phone = normalisePhone(value);
  const showInvalid = value.trim().length > 6 && !phone;

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!phone || !consent) return;
        setBusy(true);
        try {
          await onSave(phone);
        } finally {
          setBusy(false);
        }
      }}
    >
      <Field>
        <FieldLabel htmlFor="whatsapp-number">WhatsApp number</FieldLabel>
        <Input
          autoComplete="tel"
          id="whatsapp-number"
          inputMode="tel"
          placeholder="0803 123 4567"
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
        <FieldDescription>
          {showInvalid
            ? "This is not a valid phone number. Nigerian numbers have 11 digits starting with 0, or start with +234."
            : phone
              ? `Messages will go to ${formatPhone(phone)}.`
              : "Nigerian numbers can be typed as 0803 123 4567. Other countries need the + and country code."}
        </FieldDescription>
      </Field>
      <label className="flex items-start gap-3 text-sm">
        <Checkbox checked={consent} onChange={(event) => setConsent(event.target.checked)} />
        <span>
          I agree to receive the reports below on WhatsApp from the Kano Health Budget platform. I can stop them at
          any time by replying STOP or turning them off here.
        </span>
      </label>
      <div className="flex gap-2">
        <Button disabled={!phone || !consent || busy} type="submit">
          {busy ? "Saving…" : submitLabel}
        </Button>
        {onCancel ? (
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
      </div>
    </form>
  );
}

function ReconsentForm({ onConfirm }: { onConfirm: () => Promise<void> }) {
  const [consent, setConsent] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  return (
    <div className="flex flex-col gap-3">
      <label className="flex items-start gap-3 text-sm">
        <Checkbox checked={consent} onChange={(event) => setConsent(event.target.checked)} />
        <span>I agree to receive the reports below on WhatsApp from the Kano Health Budget platform again.</span>
      </label>
      <div>
        <Button
          disabled={!consent || busy}
          type="button"
          onClick={async () => {
            setBusy(true);
            try {
              await onConfirm();
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "Saving…" : "Turn WhatsApp messages back on"}
        </Button>
      </div>
    </div>
  );
}

export function NotificationSettingsRoute() {
  const { profile, loading } = useAuth();
  const [preferences, setPreferences] = React.useState<NotificationPreferences | null>(null);
  const [contact, setContact] = React.useState<WhatsAppContactRow | null | undefined>(undefined);
  const [editingNumber, setEditingNumber] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState<PreferenceKey | null>(null);

  React.useEffect(() => {
    if (!supabase || !profile) return;
    getNotificationPreferences(supabase, profile.id)
      .then(setPreferences)
      .catch((cause) => {
        setError(cause instanceof Error ? cause.message : "Could not load your notification settings.");
        setPreferences(DEFAULT_NOTIFICATION_PREFERENCES);
      });
    getOwnWhatsAppContact(supabase, profile.id)
      .then(setContact)
      .catch((cause) => {
        setError(cause instanceof Error ? cause.message : "Could not load your WhatsApp number.");
        setContact(null);
      });
  }, [profile]);

  const toggle = async (key: PreferenceKey, value: boolean) => {
    if (!supabase || !profile || !preferences) return;
    const previous = preferences;
    const next = { ...preferences, [key]: value };
    setPreferences(next);
    setSaving(key);
    const channel = key.startsWith("whatsapp_") ? "WhatsApp message" : "Email";
    try {
      await saveNotificationPreferences(supabase, profile.id, next);
      toast.success(value ? `${channel} turned on.` : `${channel} turned off.`);
    } catch (cause) {
      setPreferences(previous);
      toast.error(cause instanceof Error ? cause.message : "Could not save your notification settings.");
    } finally {
      setSaving(null);
    }
  };

  const reloadContact = async () => {
    if (!supabase || !profile) return;
    setContact(await getOwnWhatsAppContact(supabase, profile.id));
  };

  const saveNumber = async (phone: string) => {
    if (!supabase || !profile) return;
    try {
      await saveOwnWhatsAppNumber(supabase, profile.id, phone);
      await reloadContact();
      setEditingNumber(false);
      toast.success("WhatsApp number saved.");
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not save your WhatsApp number.");
    }
  };

  const removeNumber = async () => {
    if (!supabase || !profile) return;
    try {
      await removeOwnWhatsAppNumber(supabase, profile.id);
      setContact(null);
      toast.success("WhatsApp number removed. No WhatsApp messages will be sent to you.");
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not remove your WhatsApp number.");
    }
  };

  const ready = !loading && profile && preferences;
  const viewOnly = profile ? isMdaViewer(profile) : false;
  const whatsappActive = Boolean(contact && contact.active && !contact.opted_out_at);

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Notifications"
        description="Choose which emails and WhatsApp messages you receive. In-app notifications are not affected."
      />
      {error ? (
        <Alert variant="warning">
          <AlertTitle>Settings could not be loaded</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <Card>
        <CardHeader>
          <CardTitle>Emails</CardTitle>
          <CardDescription>
            Emails go to the address you sign in with. Everything is on unless you turn it off.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!ready ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : (
            <PreferenceList
              options={emailOptionsFor(profile.role, viewOnly)}
              preferences={preferences}
              saving={saving}
              onToggle={(key, value) => void toggle(key, value)}
            />
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>WhatsApp</CardTitle>
          <CardDescription>
            WhatsApp messages go only to a number you add here, and only after you agree to receive them. Reply STOP
            to any message to stop them all.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          {!ready || contact === undefined ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : (
            <>
              {!contact || editingNumber ? (
                <WhatsAppNumberForm
                  initial={contact ? formatPhone(contact.phone_e164) : ""}
                  submitLabel={contact ? "Save new number" : "Save number"}
                  onCancel={contact ? () => setEditingNumber(false) : undefined}
                  onSave={saveNumber}
                />
              ) : contact.opted_out_at ? (
                <div className="flex flex-col gap-4">
                  <Alert variant="warning">
                    <AlertTitle>WhatsApp messages are off</AlertTitle>
                    <AlertDescription>
                      You replied STOP on {formatDay(contact.opted_out_at)}. Nothing is sent to{" "}
                      {formatPhone(contact.phone_e164)} until you turn messages back on.
                    </AlertDescription>
                  </Alert>
                  <ReconsentForm onConfirm={() => saveNumber(contact.phone_e164)} />
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-sm">
                    Messages go to <span className="font-medium">{formatPhone(contact.phone_e164)}</span>. You agreed
                    on {formatDay(contact.consent_at)}.
                  </p>
                  <div className="flex gap-2">
                    <Button size="sm" type="button" variant="outline" onClick={() => setEditingNumber(true)}>
                      Change number
                    </Button>
                    <Button size="sm" type="button" variant="ghost" onClick={() => void removeNumber()}>
                      Remove number
                    </Button>
                  </div>
                </div>
              )}
              <PreferenceList
                disabled={!whatsappActive}
                options={whatsAppOptionsFor(profile.role, viewOnly)}
                preferences={preferences}
                saving={saving}
                onToggle={(key, value) => void toggle(key, value)}
              />
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
