import type { TypedSupabaseClient } from "@/lib/supabase/client";
import type { Tables } from "@/lib/db/types";

type Client = TypedSupabaseClient;

export type WhatsAppContactRow = Tables<"whatsapp_contacts">;
export type WhatsAppDeliveryRow = Tables<"whatsapp_delivery_events">;

/** Loosely typed table access: the generated client types do not cover upsert options here. */
function table(client: Client, name: "whatsapp_contacts" | "whatsapp_delivery_events") {
  return client.from(name) as unknown as {
    select: (columns: string) => {
      eq: (column: string, value: string) => { maybeSingle: () => Promise<{ data: unknown; error: { message: string } | null }> };
      not: (column: string, operator: string, value: null) => {
        order: (column: string) => Promise<{ data: unknown; error: { message: string } | null }>;
      };
      is: (column: string, value: null) => {
        order: (column: string) => Promise<{ data: unknown; error: { message: string } | null }>;
      };
      order: (column: string, options?: { ascending: boolean }) => {
        limit: (count: number) => Promise<{ data: unknown; error: { message: string } | null }>;
      };
    };
    upsert: (values: Record<string, unknown>, options: { onConflict: string }) => Promise<{ error: { message: string } | null }>;
    insert: (values: Record<string, unknown>) => Promise<{ error: { message: string } | null }>;
    update: (values: Record<string, unknown>) => { eq: (column: string, value: string) => Promise<{ error: { message: string } | null }> };
    delete: () => { eq: (column: string, value: string) => Promise<{ error: { message: string } | null }> };
  };
}

function check(error: { message: string } | null) {
  if (!error) return;
  // Friendlier message for the list's one-number-per-entry rule.
  if (/whatsapp_contacts_list_phone_key/.test(error.message)) {
    throw new Error("That number is already on the list.");
  }
  throw new Error(error.message);
}

// ---------------------------------------------------------------------------
// A user's own number (Settings -> Notifications)
// ---------------------------------------------------------------------------

export async function getOwnWhatsAppContact(client: Client, userId: string): Promise<WhatsAppContactRow | null> {
  const { data, error } = await table(client, "whatsapp_contacts").select("*").eq("user_id", userId).maybeSingle();
  check(error);
  return (data as WhatsAppContactRow | null) ?? null;
}

/** Saves the number with consent given now; also turns messages back on after a STOP. */
export async function saveOwnWhatsAppNumber(client: Client, userId: string, phoneE164: string): Promise<void> {
  const { error } = await table(client, "whatsapp_contacts").upsert(
    {
      user_id: userId,
      phone_e164: phoneE164,
      consent_at: new Date().toISOString(),
      opted_out_at: null,
      opt_out_source: null,
      active: true,
    },
    { onConflict: "user_id" },
  );
  check(error);
}

export async function removeOwnWhatsAppNumber(client: Client, userId: string): Promise<void> {
  const { error } = await table(client, "whatsapp_contacts").delete().eq("user_id", userId);
  check(error);
}

// ---------------------------------------------------------------------------
// Admin: Commissioners and system admins, and everyone's numbers
// ---------------------------------------------------------------------------

export async function listListContacts(client: Client): Promise<WhatsAppContactRow[]> {
  const { data, error } = await table(client, "whatsapp_contacts").select("*").not("list_role", "is", null).order("name");
  check(error);
  return (data as WhatsAppContactRow[] | null) ?? [];
}

export type UserWhatsAppContact = WhatsAppContactRow & {
  profile: { full_name: string | null; role: string } | null;
};

export async function listUserContacts(client: Client): Promise<UserWhatsAppContact[]> {
  const { data, error } = await table(client, "whatsapp_contacts")
    .select("*, profile:profiles!whatsapp_contacts_user_id_fkey(full_name, role)")
    .is("list_role", null)
    .order("created_at");
  check(error);
  return (data as UserWhatsAppContact[] | null) ?? [];
}

export type ListContactInput = {
  list_role: "commissioner" | "system_admin";
  name: string;
  title: string | null;
  phone_e164: string;
  consent_at: string;
  consent_note: string | null;
  executive_summary: boolean;
  quarter_published: boolean;
};

export async function createListContact(client: Client, input: ListContactInput, actorId: string): Promise<void> {
  const { error } = await table(client, "whatsapp_contacts").insert({ ...input, created_by: actorId });
  check(error);
}

export async function updateListContact(client: Client, id: string, input: Partial<ListContactInput> & { active?: boolean }): Promise<void> {
  const { error } = await table(client, "whatsapp_contacts").update(input).eq("id", id);
  check(error);
}

export async function deleteListContact(client: Client, id: string): Promise<void> {
  const { error } = await table(client, "whatsapp_contacts").delete().eq("id", id);
  check(error);
}

export async function listRecentWhatsAppDeliveries(client: Client, limit = 30): Promise<WhatsAppDeliveryRow[]> {
  const { data, error } = await table(client, "whatsapp_delivery_events")
    .select("id, recipient_name, phone_e164, template_key, template_name, status, error_message, created_at, sent_at, status_updated_at")
    .order("created_at", { ascending: false })
    .limit(limit);
  check(error);
  return (data as WhatsAppDeliveryRow[] | null) ?? [];
}
