import type { NextConfig } from "next";

// ترويسات أمان خفيفة دون CSP أو حظر دفع، لأن Pi Browser يحتاج حرية كاملة لجسر SDK كما في pispace العامل
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
