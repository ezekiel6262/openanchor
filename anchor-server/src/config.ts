import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";
import type { Deployment } from "@openanchor/shared";
// Bundled at build time, so the server also works where it can't read the repo at runtime (Vercel).
import deploymentJson from "../../deployments/testnet.json" with { type: "json" };

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function readJson<T>(path: string, fallback: T): T {
  try {
    return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : fallback;
  } catch {
    return fallback;
  }
}

/** Local dev reads secrets from .data/keys.json (written by the scripts). */
function localKey(name: string): string | undefined {
  const keys = readJson<Record<string, string>>(resolve(/*turbopackIgnore: true*/ ROOT, ".data/keys.json"), {});
  return keys[name];
}

function secret(envName: string, keyName: string): Keypair {
  const s = process.env[envName] ?? localKey(keyName);
  if (!s) throw new Error(`Set ${envName} (or run the scripts to create .data/keys.json)`);
  return Keypair.fromSecret(s);
}

const port = Number(process.env.PORT ?? 3000);
const vercelUrl = process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : undefined;
const publicUrl = (process.env.PUBLIC_URL || vercelUrl || `http://localhost:${port}`).replace(/\/$/, "");

export const config = {
  port,
  publicUrl,
  /** SEP-10 home domain, e.g. "openanchor.example.com" (host[:port], no scheme). */
  homeDomain: process.env.HOME_DOMAIN ?? new URL(publicUrl).host,
  deployment: deploymentJson as Deployment,
  /** Funds escrows for SEP-24 withdrawals, relays signed releases, runs the keeper. */
  anchor: secret("ANCHOR_SECRET", "anchor"),
  /** Signs SEP-10 challenges. */
  sep10: secret("SEP10_SECRET", "sep10"),
  /** The arbiter's key. Rulings are signed by the server for whoever holds ARBITER_TOKEN. */
  arbiter: secret("ARBITER_SECRET", "arbiter"),
  /** Required to rule. With no token set, the arbiter console can't rule at all. */
  arbiterToken: process.env.ARBITER_TOKEN ?? localKey("arbiter_token"),
  /** Operator moderation: agents (G... addresses, comma-separated) never offered to users, e.g. one nobody runs any more. */
  delistedAgents: new Set((process.env.DELISTED_AGENTS ?? "").split(",").map((s) => s.trim()).filter(Boolean)),
  jwtSecret: new TextEncoder().encode(process.env.JWT_SECRET ?? localKey("jwt") ?? "dev-only-jwt-secret-change-me"),
  dataDir: resolve(/*turbopackIgnore: true*/ process.env.DATA_DIR ?? resolve(/*turbopackIgnore: true*/ ROOT, ".data")),
  /** Set on Vercel when a Blob store is connected: the store then lives in Blob instead of DATA_DIR. */
  blobToken: process.env.BLOB_READ_WRITE_TOKEN,
  /** Set when a Blob store is connected with OIDC (no read-write token). */
  blobStoreId: process.env.BLOB_STORE_ID,
  /** Blob path prefix, per deployment so a redeploy of the contracts starts with a clean store. */
  blobPrefix: process.env.BLOB_PREFIX ?? `openanchor/${(deploymentJson as Deployment).contracts.escrow}`,
  /** Serverless: no long-running loops; background work runs after requests (see runtime.ts). */
  serverless: Boolean(process.env.VERCEL),
  serveApp: process.env.SERVE_APP !== "0",
};

export type Config = typeof config;
