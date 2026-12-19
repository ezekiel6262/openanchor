/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ["@openanchor/shared"],
  reactStrictMode: true,
  // The anchor server (Express) serves this app; API and SEP routes live there.
  // For `next dev` on its own, proxy them to a separately running server.
  async rewrites() {
    const api = process.env.ANCHOR_API_URL;
    if (!api) return [];
    return ["/api/:path*", "/sep24/:path*", "/sep38/:path*", "/auth", "/.well-known/:path*"].map((source) => ({
      source,
      destination: `${api}${source}`,
    }));
  },
};
export default nextConfig;
