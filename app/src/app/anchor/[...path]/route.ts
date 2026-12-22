/**
 * The anchor server (SEP-1/10/24/38 and the app's JSON API) served from this
 * Next.js app, so one Vercel deployment is the whole anchor. next.config
 * rewrites /api, /auth, /sep24, /sep38, /.well-known and /health here.
 */
import { after, type NextRequest } from "next/server";

// Loaded on first request, not at build time: the anchor reads its keys when it starts.
const anchor = () => import("@openanchor/anchor-server/serverless");

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function serve(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  const { backgroundTick, handle } = await anchor();
  const res = await handle(req, "/" + path.map(encodeURIComponent).join("/"));
  // Indexing, SEP-24 payment watching and keeper refunds run after the response.
  after(() => backgroundTick().catch((e) => console.warn("background:", (e as Error).message)));
  return res;
}

export { serve as GET, serve as POST, serve as PUT, serve as PATCH, serve as DELETE, serve as OPTIONS, serve as HEAD };
