import type { NextConfig } from "next";

/**
 * The browser talks to the API origin directly (NEXT_PUBLIC_API_URL) so chat and tracking streams
 * are never buffered by a proxy. The rewrites below make the web app's own domain also serve the
 * MCP endpoint and the eval-token endpoint, so either base URL works for MCP clients and tests.
 */
const apiOrigin = (
  process.env.API_ORIGIN ??
  process.env.NEXT_PUBLIC_API_URL ??
  "http://localhost:4000"
).replace(/\/$/, "");

const nextConfig: NextConfig = {
  transpilePackages: ["@twiggy/shared"],
  poweredByHeader: false,
  async rewrites() {
    return [
      { source: "/mcp", destination: `${apiOrigin}/mcp` },
      { source: "/mcp/:path*", destination: `${apiOrigin}/mcp/:path*` },
      { source: "/api/:path*", destination: `${apiOrigin}/api/:path*` },
      { source: "/health", destination: `${apiOrigin}/health` },
      { source: "/.well-known/:path*", destination: `${apiOrigin}/.well-known/:path*` },
    ];
  },
};

export default nextConfig;
