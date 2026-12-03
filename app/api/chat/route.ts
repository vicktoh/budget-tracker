import { createAgentUIStreamResponse } from "ai";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { loadProfileForUser } from "@/lib/db/memberships";
import { createAssistantAgent } from "@/lib/assistant/agent";
import { createRateLimiter } from "@/lib/server/rate-limit";

export const maxDuration = 120;

const STAFF_MESSAGES_PER_HOUR = Number(process.env.ASSISTANT_MESSAGES_PER_HOUR ?? 60);
const STAFF_MAX_MESSAGES = Number(process.env.ASSISTANT_MAX_MESSAGES ?? 40);
const limiter = createRateLimiter({ limit: STAFF_MESSAGES_PER_HOUR, windowMs: 3600_000 });

/**
 * Assistant chat endpoint. Unlike the admin routes, this deliberately uses
 * the cookie-scoped Supabase client (never the service role): every tool
 * call the agent makes runs under the caller's own JWT, so row-level
 * security gives the assistant exactly the same visibility as the user.
 */
export async function POST(request: Request) {
  if (!process.env.OPENAI_API_KEY) {
    return NextResponse.json(
      { error: "Assistant is not configured (missing OPENAI_API_KEY)." },
      { status: 503 },
    );
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Not authenticated." }, { status: 401 });
  }

  const body = (await request.json().catch(() => null)) as {
    messages?: unknown[];
  } | null;

  if (!body || !Array.isArray(body.messages) || body.messages.length === 0) {
    return NextResponse.json(
      { error: "Request must include a non-empty messages array." },
      { status: 400 },
    );
  }

  // Only user and assistant turns are accepted from the browser.
  const messages = body.messages.filter((m): m is { role: "user" | "assistant" } => {
    const role = (m as { role?: unknown } | null)?.role;
    return role === "user" || role === "assistant";
  });
  if (!messages.length) {
    return NextResponse.json({ error: "Request must include a user message." }, { status: 400 });
  }
  if (messages.length > STAFF_MAX_MESSAGES) {
    return NextResponse.json(
      { error: "This conversation is long. Start a new chat to keep answers quick and accurate." },
      { status: 400 },
    );
  }

  const rate = limiter.take(user.id);
  if (!rate.ok) {
    return NextResponse.json(
      { error: "You have sent a lot of questions in the last hour. Please try again shortly." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } },
    );
  }

  const profile = await loadProfileForUser(supabase, user);
  const agent = createAssistantAgent({ supabase, profile });

  return createAgentUIStreamResponse({
    agent,
    uiMessages: messages,
  });
}
