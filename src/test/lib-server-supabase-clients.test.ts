import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const createBrowserClient = vi.fn((..._args: unknown[]) => ({ kind: "browser" }));
const createServerClient = vi.fn((..._args: unknown[]) => ({ kind: "server" }));
vi.mock("@supabase/ssr", () => ({
  createBrowserClient: (...args: unknown[]) => createBrowserClient(...args),
  createServerClient: (...args: unknown[]) => createServerClient(...args),
}));

const cookieStore = {
  getAll: vi.fn(() => [{ name: "sb", value: "1" }]),
  set: vi.fn(),
};
vi.mock("next/headers", () => ({ cookies: async () => cookieStore }));

beforeEach(() => {
  vi.resetModules();
  createBrowserClient.mockClear();
  createServerClient.mockClear();
  cookieStore.set.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("browser client", () => {
  it("is null and throws when not configured", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "");
    const mod = await import("@/lib/supabase/client");
    expect(mod.hasSupabaseConfig).toBe(false);
    expect(mod.supabase).toBeNull();
    expect(() => mod.createClient()).toThrow("Supabase environment is not configured");
    expect(createBrowserClient).not.toHaveBeenCalled();
  });

  it("creates a singleton browser client from the public env", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://localhost:54321");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "pk");
    const mod = await import("@/lib/supabase/client");
    expect(mod.hasSupabaseConfig).toBe(true);
    expect(mod.supabase).toEqual({ kind: "browser" });
    expect(createBrowserClient).toHaveBeenCalledWith("http://localhost:54321", "pk");
    mod.createClient();
    expect(createBrowserClient).toHaveBeenCalledTimes(2);
  });
});

describe("server client", () => {
  it("wires the cookie store into the SSR client", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://localhost:54321");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "pk");
    const { createClient } = await import("@/lib/supabase/server");
    const client = await createClient();
    expect(client).toEqual({ kind: "server" });
    const [url, key, options] = createServerClient.mock.calls[0] as [
      string,
      string,
      { cookies: { getAll: () => unknown; setAll: (c: Array<{ name: string; value: string; options?: object }>) => void } },
    ];
    expect(url).toBe("http://localhost:54321");
    expect(key).toBe("pk");
    expect(options.cookies.getAll()).toEqual([{ name: "sb", value: "1" }]);
    options.cookies.setAll([
      { name: "a", value: "1", options: { path: "/" } },
      { name: "b", value: "2" },
    ]);
    expect(cookieStore.set).toHaveBeenCalledWith("a", "1", { path: "/" });
    expect(cookieStore.set).toHaveBeenCalledWith("b", "2", undefined);
  });

  it("swallows cookie write errors from Server Components", async () => {
    const { createClient } = await import("@/lib/supabase/server");
    await createClient();
    const options = createServerClient.mock.calls[0][2] as { cookies: { setAll: (c: unknown[]) => void } };
    cookieStore.set.mockImplementation(() => {
      throw new Error("read-only");
    });
    expect(() => options.cookies.setAll([{ name: "a", value: "1" }])).not.toThrow();
  });
});
