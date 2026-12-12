import type { NextConfig } from "next";

const config: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  devIndicators: false,
  experimental: { proxyClientMaxBodySize: "31mb" },
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${process.env.CLINIC_API_URL ?? "http://127.0.0.1:4100"}/:path*` }];
  },
};

export default config;
