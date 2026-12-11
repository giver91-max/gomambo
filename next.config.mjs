const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseHostname = supabaseUrl ? new URL(supabaseUrl).hostname : undefined;

// Sent on every response, /api included (SEC-7). Strict-Transport-Security
// is deliberately absent: Vercel already sends max-age=63072000 on www and on
// the apex, a second header would only duplicate it, and includeSubDomains /
// preload are a decision about the whole domain, not this app.
//
// The site is never framed (not even by itself), the camera is used only on
// our own pages (selfie and licence photos, /verify-handoff), and neither the
// microphone nor geolocation is used anywhere. reCAPTCHA, Google Analytics
// and the map tiles are loaded BY our pages, and Stripe is a top-level
// redirect, so none of them is affected by these.
//
// The CSP below carries frame-ancestors only. A full policy comes later, in
// Report-Only mode first; when it does, merge this directive into it rather
// than sending two Content-Security-Policy headers.
const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=()" },
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  experimental: {
    serverActions: {
      // Owners can upload up to 8 photos at 5MB each; the framework
      // default (1MB) rejected real camera photos with a 413.
      bodySizeLimit: "50mb",
    },
  },
  images: {
    // Car photos are uploaded at full camera resolution (multi-MB) — let
    // Next.js resize/re-encode them instead of serving the raw originals.
    remotePatterns: supabaseHostname
      ? [
          {
            protocol: "https",
            hostname: supabaseHostname,
            pathname: "/storage/v1/object/public/**",
          },
        ]
      : [],
  },
};

export default nextConfig;
