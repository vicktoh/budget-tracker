# WhatsApp notifications

WhatsApp is a second channel next to email (`docs/notifications.md`). The same
scheduled jobs plan both channels. Messages go through Meta's WhatsApp Cloud
API.

| Message | When | Who |
|---|---|---|
| Monthly executive summary, with the summary PDF | 7th of each month, 09:00 WAT (with the email) | Commissioners and system admins on the list; Admins and Viewers with a number |
| Monthly reminder | 5th of each month, 09:00 WAT (with the email) | MDA submitters with a number, when their MDA has months in the current quarter with no entries |
| Quarter published | Checked daily, 10:00 WAT | Commissioners and system admins on the list; every platform user with a number |

The quarter-published alert announces only the latest period published on
kanohealthbudget.org (`bir_reports`), only within 14 days of publication, and
once per number. Older periods published later (back-filled history) are never
announced. Its figures are the report's health-sector row, the same row the
public site shows (spent ÷ original budget).

## Recipients and consent

- **Commissioners and system admins** are kept by Admins at **Admin → WhatsApp**
  (`/admin/whatsapp`): name, title, number, the date they agreed and how. They
  need no platform account. Each can have the executive summary and the
  quarter alert on or off. Admins deactivate an entry to stop messages.
- **Platform users** add their own number at **Settings → Notifications** and
  tick the consent box. Each report their role receives has its own switch
  (`notification_preferences.whatsapp_*`). Removing the number stops everything.
- **Replying STOP** (also STOP ALL, UNSUBSCRIBE, CANCEL, END, QUIT, OPT OUT)
  stops every message to that number, list entry or user, and skips anything
  already queued for it. **START** turns messages back on. Both get a one-line
  confirmation when the channel is live.
- A number gets one copy of each message, even if it is on the list and also
  belongs to a user.

Tables: `whatsapp_contacts` (numbers, consent, opt-out) and
`whatsapp_delivery_events` (outbox). Migration
`20261106120000_whatsapp_notifications.sql`.

## Modes

`WHATSAPP_MODE` on the server:

| Mode | Effect |
|---|---|
| `off` (default; also any unknown value) | Nothing recorded or sent |
| `dry_run` | Jobs record each message in `whatsapp_delivery_events` with status `dry_run`; nothing is sent. Dry-run rows never block a later live send |
| `live` | Messages are queued and sent |

Any job called with `{ "dryRun": true }` records nothing in any mode and returns
every WhatsApp message (recipient, masked number, full text) plus the people not
reached and why. **Admin → WhatsApp → Preview** runs this for each report.

```bash
curl -s -X POST "$APP/api/notifications/executive-summary" -H "x-cron-secret: $SECRET" -H 'Content-Type: application/json' -d '{"dryRun":true}'
```

The same works for `/api/notifications/monthly-reminders` and
`/api/notifications/quarter-published`, with an optional `"runDate"`.

## Templates to submit in WhatsApp Manager

Category **Utility**, language **English (en)**. The names and text must match
`WHATSAPP_TEMPLATES` in `src/lib/notifications/whatsapp.ts` exactly. Meta may
re-categorise a template as Marketing, which changes the price per message.

**`health_budget_monthly_summary`**
- Header: Document (sample: any PDF)
- Body:
  ```
  Kano State health budget summary for {{1}}. Figures are for FY {{2}}, with actuals recorded up to {{3}}.

  Approved budget: {{4}}
  Released: {{5}}, {{6}} of the budget
  Spent: {{7}}, {{8}} of the budget
  MDAs falling behind: {{9}} of {{10}}

  The full summary is attached.
  ```
- Footer: `Reply STOP to stop these messages`
- Samples: November 2026 · 2026 · 30 Sept 2026 · ₦146.20bn · ₦72.10bn · 49.3% · ₦58.10bn · 39.7% · 9 · 18

**`mda_monthly_entries_reminder`**
- Body:
  ```
  Hello {{1}}. The Kano Health Budget platform has no funding or expenditure entries from {{2}} for {{3}}. Please record the entries for these months on the platform.
  ```
- Footer: `Reply STOP to stop these messages`
- Button: Visit website, "Record entries", dynamic URL `https://kanohealthbudget.org/{{1}}` (sample `expenditure/new`)
- Samples: Amina · Hospital Management Board · October 2026

**`quarter_report_published`**
- Body:
  ```
  The {{1}} Budget Implementation Report is published on kanohealthbudget.org.

  Health sector, {{2}}: approved budget {{3}}, spent {{4}}, {{5}} of the budget.
  ```
- Footer: `Reply STOP to stop these messages`
- Button: Visit website, "View the report", dynamic URL `https://kanohealthbudget.org/reports/{{1}}` (sample `2026-Q3`)
- Samples: Q3 2026 · January–September 2026 · ₦214.84bn · ₦138.96bn · 64.7%

## Setup (one-off)

1. **Meta.** A Meta Business account with business verification complete, a
   WhatsApp Business Account, and a phone number that is not registered on the
   WhatsApp app. Create a system user with a permanent token that has the
   `whatsapp_business_messaging` and `whatsapp_business_management`
   permissions. Note the **phone number ID** (not the number itself).
2. **Templates.** Submit the three templates above and wait for approval.
3. **Database.** Apply `20261106120000_whatsapp_notifications.sql`. It changes
   nothing for the current app: new tables, and new preference columns that
   default to on.
4. **Secrets.** In Cloud Secret Manager create `WHATSAPP_ACCESS_TOKEN`,
   `WHATSAPP_APP_SECRET` (Meta app → App settings → Basic) and
   `WHATSAPP_WEBHOOK_VERIFY_TOKEN` (any long random string). Grant App Hosting
   access, then add to `apphosting.yaml`. Do not add the secret references
   before the secrets exist; the rollout fails if they are missing.

   ```yaml
   - variable: WHATSAPP_MODE
     value: "dry_run"
     availability: [RUNTIME]
   - variable: WHATSAPP_PHONE_NUMBER_ID
     value: "<phone number id>"
     availability: [RUNTIME]
   - variable: WHATSAPP_ACCESS_TOKEN
     secret: WHATSAPP_ACCESS_TOKEN
     availability: [RUNTIME]
   - variable: WHATSAPP_APP_SECRET
     secret: WHATSAPP_APP_SECRET
     availability: [RUNTIME]
   - variable: WHATSAPP_WEBHOOK_VERIFY_TOKEN
     secret: WHATSAPP_WEBHOOK_VERIFY_TOKEN
     availability: [RUNTIME]
   ```

   `WHATSAPP_GRAPH_VERSION` is optional (default `v23.0`).
5. **Deploy**, then apply `20261106120100_schedule_whatsapp_quarter_alert.sql`
   (the daily quarter check).
6. **Webhook.** In the Meta app, WhatsApp → Configuration: callback URL
   `https://kanohealthbudget.org/api/whatsapp/webhook`, the verify token from
   step 4, and subscribe to the `messages` field. This carries STOP / START
   replies and delivery statuses.
7. **Dry run.** With `WHATSAPP_MODE=dry_run`, check Admin → WhatsApp → Recent
   messages after the 5th and 7th. Switch to `live` only when the recipients
   and wording are right.

## Checking

```sql
select template_key, status, count(*) from whatsapp_delivery_events group by 1, 2 order by 1, 2;
select recipient_name, template_key, status, error_message from whatsapp_delivery_events where status = 'failed' order by created_at desc;
select coalesce(name, user_id::text), phone_e164, opted_out_at from whatsapp_contacts where opted_out_at is not null;
```
