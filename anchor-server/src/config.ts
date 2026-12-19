import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";
import type { AgentProfile, Deployment } from "@openanchor/shared";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function readJson<T>(path: string, fallback?: T): T {
  if (!existsSync(path)) {
    if (fallback !== undefined) return fallback;
    throw new Error(`Missing ${path}. Run \`npm run deploy && npm run seed\` first.`);
  }
  return JSON.parse(readFileSync(path, "utf8"));
}

/** Local dev reads secrets from .data/keys.json (written by the scripts). */
function localKey(name: string): string | undefined {
  const keys = readJson<Record<string, string>>(resolve(ROOT, ".data/keys.json"), {});
  return keys[name];
}

function secret(envName: string, keyName: string): Keypair {
  const s = process.env[envName] ?? localKey(keyName);
  if (!s) throw new Error(`Set ${envName} (or run the scripts to create .data/keys.json)`);
  return Keypair.fromSecret(s);
}

const port = Number(process.env.PORT ?? 3000);
const publicUrl = (process.env.PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/$/, "");

export const config = {
  port,
  publicUrl,
  /** SEP-10 home domain, e.g. "openanchor.example.com" (host[:port], no scheme). */
  homeDomain: process.env.HOME_DOMAIN ?? new URL(publicUrl).host,
  deployment: readJson<Deployment>(resolve(ROOT, "deployments/testnet.json")),
  profiles: readJson<Record<string, AgentProfile & { name: string }>>(resolve(ROOT, "deployments/agents.json"), {}),
  /** Holds the faucet float, funds escrows for SEP-24 wallets, relays signed releases, runs the keeper. */
  anchor: secret("ANCHOR_SECRET", "anchor"),
  /** Signs SEP-10 challenges. */
  sep10: secret("SEP10_SECRET", "sep10"),
  /** Testnet-only arbiter key so the hosted demo can rule disputes. */
  arbiter: secret("ARBITER_SECRET", "arbiter"),
  arbiterToken: process.env.ARBITER_TOKEN ?? "demo-arbiter",
  jwtSecret: new TextEncoder().encode(process.env.JWT_SECRET ?? localKey("jwt") ?? "dev-only-jwt-secret-change-me"),
  dataDir: resolve(process.env.DATA_DIR ?? resolve(ROOT, ".data")),
  /** Agent secrets the demo bot may act for (seeded agents only). */
  botKeys: (): Record<string, Keypair> => {
    const out: Record<string, Keypair> = {};
    const env = process.env.BOT_AGENT_SECRETS; // comma-separated, for hosted deploys
    const secrets = env
      ? env.split(",").map((s) => s.trim()).filter(Boolean)
      : Object.entries(readJson<Record<string, string>>(resolve(ROOT, ".data/keys.json"), {}))
          .filter(([k]) => k.startsWith("agent_"))
          .map(([, v]) => v);
    for (const s of secrets) {
      const kp = Keypair.fromSecret(s);
      out[kp.publicKey()] = kp;
    }
    return out;
  },
  serveApp: process.env.SERVE_APP !== "0",
  botEnabled: process.env.AGENT_BOT !== "0",
  /** Delay before honest bot agents accept and pay, to make the demo watchable. */
  botDelayMs: Number(process.env.BOT_DELAY_MS ?? 4000),
  faucetAmount: process.env.FAUCET_AMOUNT ?? "500",
};

export type Config = typeof config;
