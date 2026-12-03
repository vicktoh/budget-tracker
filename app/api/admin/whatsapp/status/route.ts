import { NextResponse } from "next/server";
import { requireAdminActor } from "@/lib/server/admin-users";
import { whatsAppStatus } from "@/lib/server/whatsapp";

export const dynamic = "force-dynamic";

/** WhatsApp channel status for the Admin page: mode and which settings are present (never their values). */
export async function GET(request: Request) {
  const actor = await requireAdminActor(request);
  if ("error" in actor) return actor.error;
  return NextResponse.json(whatsAppStatus());
}
