import type { NextConfig } from "next";
import withSerwistInit from "@serwist/next";

const supabaseOrigin = (() => {
  try {
    return new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").origin;
  } catch {
    return "";
  }
})();
const supabaseWs = supabaseOrigin.replace(/^https:/, "wss:");

/**
 * Content Security Policy. Next.js inlines bootstrap scripts, so script-src
 * keeps 'unsafe-inline' (a nonce-based policy is the follow-up). The policy
 * still blocks framing (clickjacking), plugins, <base> hijacking, form posts
 * to other sites and connections to any origin not listed here.
 */
const csp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com https://static.cloudflareinsights.com",
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob: ${supabaseOrigin} https://*.supabase.co`,
  "font-src 'self' data:",
  // *.supabase.co is listed too, in case NEXT_PUBLIC_SUPABASE_URL is not set at build time.
  `connect-src 'self' ${supabaseOrigin} ${supabaseWs} https://*.supabase.co wss://*.supabase.co https://challenges.cloudflare.com https://cloudflareinsights.com`,
  "frame-src https://challenges.cloudflare.com",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "upgrade-insecure-requests",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  outputFileTracingRoot: import.meta.dirname,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

const withSerwist = withSerwistInit({
  swSrc: "app/sw.ts",
  swDest: "public/sw.js",
  // Service workers + HMR don't mix; keep dev free of stale caches.
  disable: process.env.NODE_ENV === "development",
  // Don't fall back unauthenticated app routes to a cached shell that could
  // leak another session's view; the document cache handles offline shell.
  reloadOnOnline: true,
});

export default withSerwist(nextConfig);
