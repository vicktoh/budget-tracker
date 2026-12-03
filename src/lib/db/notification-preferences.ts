import type { TypedSupabaseClient } from "@/lib/supabase/client";
import type { Tables } from "@/lib/db/types";

type Client = TypedSupabaseClient;

export type NotificationPreferences = Pick<
  Tables<"notification_preferences">,
  | "entry_comment_emails"
  | "monthly_reminder_emails"
  | "executive_summary_emails"
  | "whatsapp_executive_summary"
  | "whatsapp_monthly_reminder"
  | "whatsapp_quarter_published"
>;

/**
 * No stored row means every email the user's role receives is on. WhatsApp
 * messages also need a number and consent (whatsapp_contacts), so their
 * preferences can default to on too.
 */
export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  entry_comment_emails: true,
  monthly_reminder_emails: true,
  executive_summary_emails: true,
  whatsapp_executive_summary: true,
  whatsapp_monthly_reminder: true,
  whatsapp_quarter_published: true,
};

const PREFERENCE_COLUMNS =
  "entry_comment_emails, monthly_reminder_emails, executive_summary_emails, whatsapp_executive_summary, whatsapp_monthly_reminder, whatsapp_quarter_published";

export async function getNotificationPreferences(client: Client, userId: string): Promise<NotificationPreferences> {
  const { data, error } = await client
    .from("notification_preferences")
    .select(PREFERENCE_COLUMNS)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  return (data as NotificationPreferences | null) ?? DEFAULT_NOTIFICATION_PREFERENCES;
}

export async function saveNotificationPreferences(
  client: Client,
  userId: string,
  preferences: NotificationPreferences,
): Promise<void> {
  const table = client.from("notification_preferences") as unknown as {
    upsert: (
      values: Record<string, unknown>,
      options: { onConflict: string },
    ) => Promise<{ error: { message: string } | null }>;
  };
  const { error } = await table.upsert({ user_id: userId, ...preferences }, { onConflict: "user_id" });
  if (error) throw error;
}
