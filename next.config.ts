import type { NextConfig } from "next";

const api = process.env.CLINIC_API_URL;
const cloud = process.env.CLINIC_RUNTIME === "vercel" || (process.env.VERCEL === "1" && !api);
const config: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  devIndicators: false,
  experimental: { proxyClientMaxBodySize: "31mb" },
  outputFileTracingIncludes: { "/api/**/*": ["./samples/**/*"] },
  outputFileTracingExcludes: { "/*": ["./.clinic-data/**/*", "./.venv/**/*"] },
  async rewrites() {
    return {
      beforeFiles: cloud ? [] : [{ source: "/api/:path*", destination: (api ?? "http://127.0.0.1:4100") + "/:path*" }],
    };
  },
};

export default config;
