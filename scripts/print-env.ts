/**
 * Print the environment a hosted server needs, from .data/keys.json.
 * Testnet keys only. Paste the output into your host's secret settings:
 *
 *   npm run -w scripts print-env -- https://openanchor.example.com
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT } from "./lib/env.ts";

const url = (process.argv[2] ?? "").replace(/\/$/, "");
if (!/^https:\/\//.test(url)) {
  console.error("Usage: npm run -w scripts print-env -- https://your-public-domain");
  process.exit(1);
}
const keys = JSON.parse(readFileSync(resolve(ROOT, ".data/keys.json"), "utf8")) as Record<string, string>;
const bots = Object.entries(keys).filter(([k]) => k.startsWith("agent_")).map(([, v]) => v);
const env: Record<string, string> = {
  PUBLIC_URL: url,
  ANCHOR_SECRET: keys.anchor,
  SEP10_SECRET: keys.sep10,
  ARBITER_SECRET: keys.arbiter,
  JWT_SECRET: keys.jwt,
  BOT_AGENT_SECRETS: bots.join(","),
  ARBITER_TOKEN: "demo-arbiter",
};
for (const [k, v] of Object.entries(env)) console.log(`${k}=${v}`);
