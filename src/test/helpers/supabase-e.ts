/**
 * Mutable stand-in for "@/lib/supabase". Use with:
 *   vi.mock("@/lib/supabase", () => supabaseModuleMock);
 * after importing `supabaseState` via vi.hoisted / module import.
 */
export const supabaseState: { configured: boolean; client: unknown } = {
  configured: true,
  client: { auth: {} },
};

export const supabaseModuleMock = {
  get hasSupabaseConfig() {
    return supabaseState.configured;
  },
  get supabase() {
    return supabaseState.configured ? supabaseState.client : null;
  },
  createClient: () => supabaseState.client,
};
