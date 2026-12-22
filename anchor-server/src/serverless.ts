/**
 * Runs the anchor inside a serverless function (Vercel), behind a Next.js
 * route handler. The Express app listens on loopback inside the function
 * instance and each request is forwarded to it, so the same code serves
 * both hosts. State is loaded before the request, flushed before the
 * response, and background work runs afterwards (see runtime.ts).
 */
import type { AddressInfo } from "node:net";
import { createApp } from "./server.ts";
import { backgroundTick, beforeRequest, flush } from "./runtime.ts";
import { blobAuth } from "./store.ts";

let base: Promise<string> | undefined;

function listen(): Promise<string> {
  base ??= new Promise<string>((resolve, reject) => {
    const srv = createApp().listen(0, "127.0.0.1", () => {
      resolve(`http://127.0.0.1:${(srv.address() as AddressInfo).port}`);
    });
    srv.on("error", (e) => {
      base = undefined;
      reject(e);
    });
  });
  return base;
}

const HOP = ["connection", "keep-alive", "transfer-encoding", "content-length", "content-encoding", "host"];

/** Forward a request for `path` (e.g. "/api/agents") to the anchor. */
export async function handle(req: Request, path: string): Promise<Response> {
  const oidc =
    req.headers.get("x-vercel-oidc-token") ??
    (process.env.BLOB_STORE_ID
      ? await import("@vercel/oidc").then((m) => m.getVercelOidcToken()).catch(() => undefined)
      : undefined);
  if (oidc) blobAuth.oidcToken = oidc;
  await beforeRequest();
  const url = new URL(req.url);
  const headers = new Headers(req.headers);
  for (const h of HOP) headers.delete(h);
  headers.delete("x-vercel-oidc-token");
  headers.set("x-forwarded-host", req.headers.get("x-forwarded-host") ?? url.host);
  headers.set("x-forwarded-proto", req.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", ""));
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const r = await fetch(`${await listen()}${path}${url.search}`, {
    method: req.method,
    headers,
    body: hasBody ? await req.arrayBuffer() : undefined,
    redirect: "manual",
  });
  const body = req.method === "HEAD" ? null : await r.arrayBuffer();
  await flush();
  const out = new Headers(r.headers);
  for (const h of HOP) out.delete(h);
  return new Response(body, { status: r.status, statusText: r.statusText, headers: out });
}

export { backgroundTick };
