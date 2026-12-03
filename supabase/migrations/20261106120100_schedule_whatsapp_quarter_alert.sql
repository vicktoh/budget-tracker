-- Daily check for a newly published quarter (WhatsApp alert), 10:00 WAT.
-- The route announces only the latest published period, within 14 days of
-- publication, once per number, and does nothing while WHATSAPP_MODE is off.
-- The monthly WhatsApp messages go out with the existing email jobs
-- (reminders on the 5th, executive summary on the 7th); WhatsApp retries go
-- out with the existing 10-minute dispatch job.

select cron.unschedule(jobname)
from cron.job
where jobname = 'notifications-quarter-published';

select cron.schedule(
  'notifications-quarter-published',
  '0 9 * * *',
  $$select app_private.call_notification_route('/api/notifications/quarter-published', 120000)$$
);
