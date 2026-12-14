import type { NextConfig } from "next";

/**
 * Content-Security-Policy.
 *
 * - `default-src 'self'`: semua resource default dari origin sendiri.
 * - `connect-src`: izinkan koneksi ke Supabase (REST + Realtime websocket).
 *   Saat develop dengan Supabase lokal (127.0.0.1:54321) otomatis ditambahkan
 *   ke whitelist. Di production, hanya `*.supabase.co` yang diizinkan.
 * - `script-src`: butuh `'unsafe-inline'` untuk Next.js hydration script
 *   inline. Nonce-based CSP butuh refactor proxy.ts; ditunda.
 * - `style-src`: 'unsafe-inline' untuk style yang di-inject Tailwind.
 * - `img-src`: data: untuk inline SVG, blob: untuk gambar generated client.
 * - `frame-ancestors 'none'`: redundan dengan X-Frame-Options DENY tapi
 *   modern browser pakai ini.
 *
 * Catatan: laporan CSP violation tidak di-collect (perlu Sentry/server).
 */

const isDev = process.env.NODE_ENV === "development";

/** Supabase + dev-server URLs yang perlu di-allow di connect-src */
function getSupabaseConnectSrc(): string {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || "";
  const src = ["'self'"];

  if (url) {
    try {
      const parsed = new URL(url);
      const wsOrigin = parsed.origin.replace(/^http/, "ws");
      src.push(parsed.origin, wsOrigin);
    } catch {
      src.push("https://*.supabase.co", "wss://*.supabase.co");
    }
  } else {
    src.push("https://*.supabase.co", "wss://*.supabase.co");
  }

  // Next dev/HMR bisa membuka websocket di random localhost port.
  if (isDev) {
    src.push(
      "http://127.0.0.1:*",
      "ws://127.0.0.1:*",
      "http://localhost:*",
      "ws://localhost:*",
    );
  }

  return src.join(" ");
}

// React development mode memerlukan eval() untuk debugging features
// (reconstructing callstacks). Di production, eval tidak diperlukan.
const csp = [
  "default-src 'self'",
  `connect-src ${getSupabaseConnectSrc()}`,
  isDev
    ? "script-src 'self' 'unsafe-inline' 'unsafe-eval'"
    : "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

const nextConfig: NextConfig = {
  // Default security headers — diterapkan ke semua route.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            value:
              "camera=(), microphone=(), geolocation=(), interest-cohort=()",
          },
          ...(isDev
            ? []
            : [
                {
                  key: "Strict-Transport-Security",
                  value: "max-age=63072000; includeSubDomains",
                },
              ]),
          { key: "Content-Security-Policy", value: csp },
        ],
      },
    ];
  },
};

export default nextConfig;
