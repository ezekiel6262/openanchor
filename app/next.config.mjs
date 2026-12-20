import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ANCHOR_PATHS = ["/api/:path*", "/sep24/:path*", "/sep38/:path*", "/auth", "/.well-known/:path*", "/health"];

/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ["@openanchor/shared", "@openanchor/anchor-server"],
  serverExternalPackages: ["express", "cors", "@stellar/stellar-sdk", "@vercel/blob"],
  outputFileTracingRoot: root,
  turbopack: { root },
  reactStrictMode: true,
  async rewrites() {
    // `next dev` against a separately running anchor server.
    const api = process.env.ANCHOR_API_URL;
    if (api) return ANCHOR_PATHS.map((source) => ({ source, destination: `${api}${source}` }));
    // Otherwise the anchor runs inside this app (app/src/app/anchor), as on Vercel.
    return {
      beforeFiles: ANCHOR_PATHS.map((source) => ({ source, destination: `/anchor${source}` })),
      afterFiles: [],
      fallback: [],
    };
  },
};
export default nextConfig;
