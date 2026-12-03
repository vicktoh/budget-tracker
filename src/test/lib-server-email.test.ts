import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeSupabase } from "@/test/supabase-fake";

const sendMock = vi.fn();
const resendCtor = vi.fn();
vi.mock("resend", () => ({
  Resend: class {
    emails = { send: (...args: unknown[]) => sendMock(...args) };
    constructor(key: string) {
      resendCtor(key);
    }
  },
}));

import { isEmailConfigured, sendAccountActionEmail, sendEmail } from "@/lib/server/email";
import { requestOrigin, sendAccountActionLink } from "@/lib/server/invites";

beforeEach(() => {
  sendMock.mockReset();
  resendCtor.mockReset();
  sendMock.mockResolvedValue({ data: { id: "msg-1" }, error: null });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("isEmailConfigured", () => {
  it("reflects RESEND_API_KEY", () => {
    vi.stubEnv("RESEND_API_KEY", "");
    expect(isEmailConfigured()).toBe(false);
    vi.stubEnv("RESEND_API_KEY", "re_test");
    expect(isEmailConfigured()).toBe(true);
  });
});

describe("sendEmail", () => {
  const message = { to: "a@example.org", subject: "Hi", html: "<p>Hi</p>", text: "Hi" };

  it("does nothing without an API key", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    const result = await sendEmail(message);
    expect(result).toEqual({ sent: false, error: expect.stringMatching(/RESEND_API_KEY/) });
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("sends with the default sender and passes the idempotency key", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EMAIL_FROM", undefined as unknown as string);
    delete process.env.EMAIL_FROM;
    const attachments = [{ filename: "a.pdf", content: Buffer.from("x") }];
    const result = await sendEmail({ ...message, attachments, idempotencyKey: "key-1" });
    expect(result).toEqual({ sent: true, messageId: "msg-1" });
    expect(resendCtor).toHaveBeenCalledWith("re_test");
    const [payload, options] = sendMock.mock.calls[0];
    expect(payload).toMatchObject({ ...message, attachments, from: expect.stringContaining("onboarding@resend.dev") });
    expect(options).toEqual({ idempotencyKey: "key-1" });
  });

  it("uses EMAIL_FROM, omits options without a key and handles a missing id", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EMAIL_FROM", "Tracker <no-reply@example.org>");
    sendMock.mockResolvedValueOnce({ data: null, error: null });
    const result = await sendEmail(message);
    expect(result).toEqual({ sent: true, messageId: null });
    expect(sendMock.mock.calls[0][0].from).toBe("Tracker <no-reply@example.org>");
    expect(sendMock.mock.calls[0][1]).toBeUndefined();
  });

  it("returns the provider error", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    sendMock.mockResolvedValueOnce({ data: null, error: { message: "rate limited" } });
    expect(await sendEmail(message)).toEqual({ sent: false, error: "rate limited" });
  });
});

describe("sendAccountActionEmail", () => {
  const link = 'https://app.example.org/auth/accept-invite?token_hash=a"b&kind=invite';

  it("refuses without an API key", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    const result = await sendAccountActionEmail({ to: "x@example.org", fullName: null, actionLink: link, kind: "invite" });
    expect(result.sent).toBe(false);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("renders an invite with the name and an escaped link", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    const result = await sendAccountActionEmail({ to: "x@example.org", fullName: "  Amina <Bello> ", actionLink: link, kind: "invite" });
    expect(result).toEqual({ sent: true });
    const payload = sendMock.mock.calls[0][0];
    expect(payload.to).toBe("x@example.org");
    expect(payload.subject).toMatch(/invited/);
    expect(payload.html).toContain("Accept invitation");
    expect(payload.html).toContain("Amina &lt;Bello&gt;");
    expect(payload.html).toContain("token_hash=a&quot;b&amp;kind=invite");
    expect(payload.html).not.toContain('a"b');
  });

  it("renders a reset and falls back to the address as greeting", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    await sendAccountActionEmail({ to: "x@example.org", fullName: "   ", actionLink: "https://a/b", kind: "reset" });
    const payload = sendMock.mock.calls[0][0];
    expect(payload.subject).toMatch(/Reset your/);
    expect(payload.html).toContain("Set a new password");
    expect(payload.html).toContain("Hello x@example.org");
  });

  it("returns the provider error", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    sendMock.mockResolvedValueOnce({ data: null, error: { message: "domain not verified" } });
    const result = await sendAccountActionEmail({ to: "x@example.org", fullName: null, actionLink: "https://a", kind: "reset" });
    expect(result).toEqual({ sent: false, error: "domain not verified" });
  });
});

describe("sendAccountActionLink", () => {
  it("reports a failure to generate the link", async () => {
    const fake = createFakeSupabase();
    fake.raw.auth.admin.generateLink.mockResolvedValueOnce({ data: null, error: { message: "user not found" } } as never);
    const result = await sendAccountActionLink({
      serviceClient: fake.client,
      email: "x@example.org",
      fullName: null,
      origin: "https://app",
      kind: "invite",
    });
    expect(fake.raw.auth.admin.generateLink).toHaveBeenCalledWith({ type: "recovery", email: "x@example.org" });
    expect(result).toEqual({ email_sent: false, email_error: "user not found" });
  });

  it("reports a generic error when no hashed token comes back", async () => {
    const fake = createFakeSupabase();
    fake.raw.auth.admin.generateLink.mockResolvedValueOnce({ data: { properties: {} }, error: null } as never);
    const result = await sendAccountActionLink({ serviceClient: fake.client, email: "x@e.org", fullName: null, origin: "https://app", kind: "reset" });
    expect(result).toEqual({ email_sent: false, email_error: "Failed to generate the invite link." });
  });

  it("emails an encoded accept-invite link", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    const fake = createFakeSupabase();
    fake.raw.auth.admin.generateLink.mockResolvedValueOnce({ data: { properties: { hashed_token: "a/b+c" } }, error: null } as never);
    const result = await sendAccountActionLink({ serviceClient: fake.client, email: "x@e.org", fullName: "X", origin: "https://app", kind: "invite" });
    expect(result).toEqual({ email_sent: true });
    expect(sendMock.mock.calls[0][0].html).toContain("https://app/auth/accept-invite?token_hash=a%2Fb%2Bc&amp;kind=invite");
  });

  it("returns the link for manual sharing when the email fails", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    const fake = createFakeSupabase();
    fake.raw.auth.admin.generateLink.mockResolvedValueOnce({ data: { properties: { hashed_token: "tok" } }, error: null } as never);
    const result = await sendAccountActionLink({ serviceClient: fake.client, email: "x@e.org", fullName: null, origin: "https://app", kind: "reset" });
    expect(result).toEqual({
      email_sent: false,
      action_link: "https://app/auth/accept-invite?token_hash=tok&kind=reset",
      email_error: expect.stringMatching(/RESEND_API_KEY/),
    });
  });
});

describe("requestOrigin", () => {
  it("prefers NEXT_PUBLIC_APP_URL without a trailing slash", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://kanohealthbudget.org/");
    expect(requestOrigin(new Request("http://0.0.0.0:8080/x"))).toBe("https://kanohealthbudget.org");
  });

  it("uses the first forwarded host and proto", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    const request = new Request("http://0.0.0.0:8080/x", {
      headers: { "x-forwarded-host": "a.example.org, b.example.org", "x-forwarded-proto": "http, https" },
    });
    expect(requestOrigin(request)).toBe("http://a.example.org");
  });

  it("defaults the forwarded proto to https, else the request URL origin", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    expect(requestOrigin(new Request("http://0.0.0.0/x", { headers: { "x-forwarded-host": "h.org" } }))).toBe("https://h.org");
    expect(requestOrigin(new Request("http://localhost:3000/x"))).toBe("http://localhost:3000");
  });
});
