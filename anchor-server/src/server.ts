/**
 * OpenAnchor anchor server.
 *
 * One process, one domain: SEP-1/10/24/38 for any Stellar wallet, the JSON
 * API for the web app, and (unless SERVE_APP=0) the Next.js web app itself.
 */
import { resolve } from "node:path";
import cors from "cors";
import express from "express";
import { config, ROOT } from "./config.ts";
import { apiRouter } from "./api.ts";
import { chargesRouter } from "./charges.ts";
import { startKeeper } from "./keeper.ts";
import { startIndexer } from "./indexer.ts";
import { sep1Router } from "./sep1.ts";
import { sep10Router } from "./sep10.ts";
import { sep24Router, startSep24Workers } from "./sep24.ts";
import { sep38Router } from "./sep38.ts";
import { syncStore } from "./store.ts";
import { ensureRates } from "./fx.ts";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", true);
  // SEP endpoints must be callable from any wallet's origin.
  app.use(cors());
  app.use(express.json({ limit: "2mb" }));
  app.use(express.urlencoded({ extended: false }));

  app.use(sep1Router());
  app.use(sep10Router());
  app.use("/sep24", sep24Router());
  app.use("/sep38", sep38Router());
  app.use("/api", apiRouter());
  app.use("/api", chargesRouter());
  app.get("/health", (_req, res) => res.json({ ok: true }));
  return app;
}

async function main() {
  await syncStore();
  await ensureRates();
  setInterval(() => ensureRates().catch(() => undefined), 5 * 60 * 1000);
  const app = createApp();

  if (config.serveApp) {
    const { default: next } = await import("next");
    const dev = process.env.NODE_ENV !== "production";
    const web = next({ dev, dir: resolve(/*turbopackIgnore: true*/ ROOT, "app") });
    await web.prepare();
    const handle = web.getRequestHandler();
    app.all("/{*path}", (req, res) => handle(req, res));
  }

  startIndexer();
  startKeeper();
  startSep24Workers();

  app.listen(config.port, () => {
    console.log(`OpenAnchor on ${config.publicUrl}`);
    console.log(`  stellar.toml  ${config.publicUrl}/.well-known/stellar.toml`);
    console.log(`  home domain   ${config.homeDomain}`);
    console.log(`  contracts     registry ${config.deployment.contracts.registry}`);
    console.log(`                escrow   ${config.deployment.contracts.escrow}`);
    console.log(`                disputes ${config.deployment.contracts.disputes}`);
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
