/**
 * Only allow post-sign-in redirects to a path on this site. Rejects absolute
 * URLs, protocol-relative URLs ("//evil.example") and backslash tricks
 * ("/\\evil.example") that browsers treat as another origin.
 */
export function safeRedirectPath(value: string | null | undefined, fallback = "/mda"): string {
  if (!value) return fallback;
  if (!value.startsWith("/")) return fallback;
  if (value.startsWith("//") || value.startsWith("/\\")) return fallback;
  if (/[\u0000-\u001f\\]/.test(value)) return fallback;
  return value;
}
