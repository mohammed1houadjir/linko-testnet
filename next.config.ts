import type { NextConfig } from "next";

// ترويسات أمان تسمح فقط بنطاقات Pi الرسمية اللازمة لعمل SDK
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=()",
  },
  {
    key: "Content-Security-Policy",
    value: [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' https://sdk.minepi.com",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data:",
      "font-src 'self'",
      "connect-src 'self' https://api.minepi.com https://sdk.minepi.com https://*.pinet.com",
      "frame-src https://*.minepi.com https://*.pinet.com",
      "frame-ancestors 'self' https://sandbox.minepi.com https://*.minepi.com https://*.pinet.com",
      "base-uri 'self'",
      "form-action 'self'",
    ].join("; "),
  },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
