/**
 * JSON API for the OpenAnchor web app. Reads come from the indexer (a cache
 * of the chain). Money-moving writes are signed by the user's own key in the
 * browser and go straight to Soroban; this API only stores off-chain
 * details and relays the pre-signed QR release.
 */
import { randomInt } from "node:crypto";
import { Router } from "express";
import { Asset, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import {
  submitSignedRelease,
  sha256,
  TESTNET,
  type MethodKey,
  type TradeView,
} from "@openanchor/shared";
import { config } from "./config.ts";
import { rpcServer, send, submitAs } from "./chain.ts";
import { agents, disputes, lastSync, refreshAgent, refreshTrade, trades } from "./indexer.ts";
import { match, type Sort } from "./matching.ts";
import { db, files, recordTradeTx, save, tradeMeta, type Evidence } from "./store.ts";
import { startCashIn } from "./sep24.ts";
import { backgroundTick } from "./runtime.ts";

const HANDSHAKE_TTL_MS = 5 * 60 * 1000;
const isG = (s: unknown): s is string => typeof s === "string" && /^G[A-Z2-7]{55}$/.test(s);

/** Evidence as stored, plus its file (kept in a separate blob) when it has one. */
async function withFile(e: Evidence): Promise<Evidence> {
  if (!e.hasFile || e.fileDataUrl) return e;
  return { ...e, fileDataUrl: (await files.get(e.hash).catch(() => undefined)) ?? undefined };
}

function tradeJson(t: TradeView) {
  const meta = db.tradeMeta[String(t.id)] ?? {};
  const a = agents.get(t.agent);
  return {
    ...t,
    meta,
    agentName: a?.name,
    agentInitials: a?.profile?.initials,
    agentBond: a?.bond,
    dispute: disputes.get(t.id),
  };
}

export function apiRouter() {
  const r = Router();

  r.get("/config", (_req, res) => {
    res.json({
      deployment: config.deployment,
      network: TESTNET,
      homeDomain: config.homeDomain,
      publicUrl: config.publicUrl,
      lastSync,
    });
  });

  r.get("/stats", (_req, res) => {
    const list = [...agents.values()];
    const byCountry: Record<string, { agents: number; bond: number; online: number }> = {};
    for (const a of list) {
      const c = (byCountry[a.country] ??= { agents: 0, bond: 0, online: 0 });
      c.agents++;
      c.bond += Number(a.bond);
      if (a.online) c.online++;
    }
    const all = [...trades.values()];
    res.json({
      agents: list.length,
      totalBond: list.reduce((s, a) => s + Number(a.bond), 0),
      trades: all.length,
      completed: all.filter((t) => t.status === "released").length,
      refunded: all.filter((t) => t.status === "refunded").length,
      disputes: all.filter((t) => t.status === "disputed" || t.status === "resolved").length,
      volume: all.filter((t) => t.status === "released").reduce((s, t) => s + Number(t.amount), 0),
      corridors: byCountry,
    });
  });

  // ----- agents -----

  r.get("/agents", (req, res) => {
    const q = req.query as Record<string, string>;
    if (q.all) return res.json({ agents: [...agents.values()] });
    res.json({
      agents: match({
        amount: q.amount,
        method: q.method as MethodKey,
        currency: q.currency,
        sort: q.sort as Sort,
        exclude: q.exclude,
      }),
    });
  });

  r.get("/agents/:address", async (req, res) => {
    const addr = String(req.params.address);
    let a = agents.get(addr);
    if (!a) a = await refreshAgent(addr).catch(() => undefined);
    if (!a) return res.status(404).json({ error: "not an agent" });
    res.json({ agent: a, ratings: db.ratings[addr] ?? [] });
  });

  r.post("/agents/:address/refresh", async (req, res) => {
    const a = await refreshAgent(String(req.params.address)).catch(() => undefined);
    if (!a) return res.status(404).json({ error: "not an agent" });
    res.json({ agent: a });
  });

  /** SEP-24 cash-in requests waiting for this agent to lock USDC (non-bot agents). */
  r.get("/agents/:address/requests", (req, res) => {
    const addr = String(req.params.address);
    const pending = Object.values(db.sep24).filter(
      (t) => t.agent === addr && t.kind === "deposit" && !t.tradeId && t.status === "pending_anchor",
    );
    res.json({ requests: pending.map(({ id, amount, currency, localAmount, method, account, startedAt }) => ({ id, amount, currency, localAmount, method, account, startedAt })) });
  });

  r.post("/requests/:id/link", async (req, res) => {
    const t = db.sep24[String(req.params.id)];
    const tradeId = Number(req.body?.tradeId);
    if (!t || !tradeId) return res.status(400).json({ error: "bad request" });
    const trade = await refreshTrade(tradeId).catch(() => undefined);
    if (!trade || trade.agent !== t.agent || trade.user !== t.account || trade.kind !== "cash_in") {
      return res.status(400).json({ error: "trade doesn't match this request" });
    }
    t.tradeId = tradeId;
    Object.assign(tradeMeta(tradeId), { currency: t.currency, localAmount: t.localAmount, sep24Id: t.id });
    save();
    res.json({ ok: true });
  });

  // ----- trades -----

  r.get("/trades", (req, res) => {
    const { user, agent } = req.query as Record<string, string>;
    const list = [...trades.values()]
      .filter((t) => (!user || t.user === user || t.funder === user) && (!agent || t.agent === agent))
      .sort((a, b) => b.id - a.id)
      .map(tradeJson);
    res.json({ trades: list });
  });

  r.get("/trades/:id", async (req, res) => {
    const id = Number(req.params.id);
    let t = trades.get(id);
    if (!t || req.query.fresh) t = await refreshTrade(id).catch(() => undefined);
    if (!t) return res.status(404).json({ error: "trade not found" });
    res.json({ trade: tradeJson(t) });
  });

  /** Called by the app right after it submits a tx, so the cache catches up now. */
  r.post("/trades/:id/refresh", async (req, res) => {
    const id = Number(req.params.id);
    const t = await refreshTrade(id).catch(() => undefined);
    if (!t) return res.status(404).json({ error: "trade not found" });
    const { label, hash } = req.body ?? {};
    if (typeof label === "string" && /^[a-z_]{2,24}$/.test(label) && /^[0-9a-f]{64}$/.test(String(hash))) {
      recordTradeTx(id, label, String(hash));
    }
    refreshAgent(t.agent).catch(() => undefined);
    res.json({ trade: tradeJson(t) });
  });

  /** Off-chain quote details for a trade the app just opened. First write wins. */
  r.post("/trades/:id/meta", (req, res) => {
    const id = Number(req.params.id);
    const m = tradeMeta(id);
    const b = req.body ?? {};
    for (const k of ["currency", "localAmount", "fee", "payoutDetails"] as const) {
      if (m[k] === undefined && typeof b[k] === "string") m[k] = b[k].slice(0, 200);
    }
    save();
    res.json({ meta: m });
  });

  /** Cash in from the app: an agent locks USDC in escrow for this account. */
  r.post("/cash-in", (req, res) => {
    const out = startCashIn(req.body ?? {});
    if ("error" in out) return res.status(out.status).json({ error: out.error });
    res.json(out);
  });

  // ----- QR handshake -----

  /** The funder's device posts its signed release and gets a 6-digit code to show. */
  r.post("/handshake", async (req, res) => {
    const { tradeId, authXdr, validUntilLedger } = req.body ?? {};
    const t = trades.get(Number(tradeId)) ?? (await refreshTrade(Number(tradeId)).catch(() => undefined));
    if (!t || !Array.isArray(authXdr) || !authXdr.length) return res.status(400).json({ error: "bad handshake" });
    if (!["open", "accepted", "paid"].includes(t.status)) return res.status(409).json({ error: "trade can't be released" });
    // Replace any older code for this trade.
    for (const [c, h] of Object.entries(db.handshakes)) if (h.tradeId === t.id && !h.redeemedTx) delete db.handshakes[c];
    let code: string;
    do code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    while (db.handshakes[code]);
    db.handshakes[code] = { code, tradeId: t.id, authXdr, validUntilLedger: Number(validUntilLedger), createdAt: new Date().toISOString() };
    save();
    res.json({ code, expiresAt: new Date(Date.now() + HANDSHAKE_TTL_MS).toISOString() });
  });

  r.get("/handshake/:code", (req, res) => {
    const h = db.handshakes[String(req.params.code)];
    if (!h) return res.status(404).json({ error: "unknown code" });
    const t = trades.get(h.tradeId);
    res.json({ tradeId: h.tradeId, amount: t?.amount, status: t?.status, redeemedTx: h.redeemedTx, createdAt: h.createdAt });
  });

  /**
   * The receiving side scans the code. Anyone holding a valid code can
   * submit it; the release still only happens because the funder signed.
   * The anchor relays it and pays the fee.
   */
  r.post("/handshake/:code/redeem", async (req, res) => {
    const h = db.handshakes[String(req.params.code)];
    if (!h) return res.status(404).json({ error: "unknown code" });
    if (h.redeemedTx) return res.json({ hash: h.redeemedTx, tradeId: h.tradeId });
    if (Date.now() - Date.parse(h.createdAt) > HANDSHAKE_TTL_MS) return res.status(410).json({ error: "code expired" });
    try {
      const hash = await submitAs(config.anchor, () =>
        submitSignedRelease({ deployment: config.deployment, tradeId: h.tradeId, authXdr: h.authXdr, relayer: config.anchor }),
      );
      h.redeemedTx = hash;
      recordTradeTx(h.tradeId, "release", hash);
      save();
      const t = await refreshTrade(h.tradeId);
      refreshAgent(t.agent).catch(() => undefined);
      res.json({ hash, tradeId: h.tradeId });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  // ----- evidence -----

  /** Store an evidence file off-chain; the app then posts its hash on-chain. */
  r.post("/evidence", async (req, res) => {
    const { tradeId, party, text, fileName, fileDataUrl } = req.body ?? {};
    if (!Number(tradeId) || !isG(party)) return res.status(400).json({ error: "tradeId and party are required" });
    if (fileDataUrl && String(fileDataUrl).length > 1_500_000) return res.status(413).json({ error: "file too large (1 MB max)" });
    const body = JSON.stringify({ tradeId: Number(tradeId), party, text: String(text ?? "").slice(0, 4000), fileName, fileDataUrl });
    const hash = sha256(body).toString("hex");
    db.evidence[hash] = {
      hash,
      tradeId: Number(tradeId),
      party,
      text: String(text ?? "").slice(0, 4000),
      fileName,
      hasFile: Boolean(fileDataUrl),
      at: new Date().toISOString(),
    };
    try {
      if (fileDataUrl) await files.put(hash, String(fileDataUrl));
    } catch (e) {
      delete db.evidence[hash];
      return res.status(500).json({ error: `could not store file: ${(e as Error).message}` });
    }
    save();
    res.json({ hash });
  });

  r.get("/evidence/:hash", async (req, res) => {
    const e = db.evidence[String(req.params.hash)];
    if (!e) return res.status(404).json({ error: "not found" });
    res.json({ evidence: await withFile(e) });
  });

  // ----- arbiter (testnet: one key held by the server, gated by a token) -----

  r.get("/disputes", async (_req, res) => {
    const list = await Promise.all(
      [...disputes.values()].map(async (d) => ({
        ...d,
        trade: trades.get(d.tradeId) && tradeJson(trades.get(d.tradeId)!),
        files: await Promise.all(d.evidence.map((e) => db.evidence[e.hash]).filter(Boolean).map(withFile)),
      })),
    );
    res.json({ disputes: list.sort((a, b) => b.tradeId - a.tradeId) });
  });

  r.post("/arbiter/rule", async (req, res) => {
    const { tradeId, userWins, token } = req.body ?? {};
    if (token !== config.arbiterToken) return res.status(403).json({ error: "arbiter token required" });
    try {
      const out = await submitAs(config.arbiter, async (c) =>
        send(await c.disputes.rule({ trade_id: BigInt(tradeId), user_wins: Boolean(userWins) })),
      );
      recordTradeTx(Number(tradeId), "ruling", out.hash);
      const t = await refreshTrade(Number(tradeId));
      await refreshAgent(t.agent);
      res.json({ hash: out.hash, slashed: String(out.result) });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  // ----- ratings -----

  r.post("/ratings", (req, res) => {
    const { tradeId, stars, by } = req.body ?? {};
    const t = trades.get(Number(tradeId));
    if (!t || t.status !== "released" || (by !== t.user && by !== t.funder)) return res.status(400).json({ error: "can't rate" });
    const list = (db.ratings[t.agent] ??= []);
    if (list.some((x) => x.tradeId === t.id)) return res.json({ ok: true });
    list.push({ tradeId: t.id, stars: Math.max(1, Math.min(5, Number(stars))), by });
    save();
    res.json({ ok: true });
  });

  // ----- background work (Vercel cron backstop) -----

  r.get("/cron", async (req, res) => {
    const secret = process.env.CRON_SECRET;
    if (secret && req.get("authorization") !== `Bearer ${secret}`) return res.status(401).json({ error: "unauthorized" });
    await backgroundTick(true);
    res.json({ ok: true, at: new Date().toISOString() });
  });

  // ----- testnet faucet -----

  /** Sends test USDC to a new wallet. The account must already trust USDC. */
  r.post("/faucet", async (req, res) => {
    const address = req.body?.address;
    if (!isG(address)) return res.status(400).json({ error: "address required" });
    const last = db.faucet[address] ?? 0;
    if (Date.now() - last < 60 * 60 * 1000) return res.status(429).json({ error: "faucet used recently for this address" });
    db.faucet[address] = Date.now();
    save();
    try {
      const hash = await submitAs(config.anchor, async () => {
        const acc = await rpcServer.getAccount(config.anchor.publicKey());
        const tx = new TransactionBuilder(acc, { fee: "1000", networkPassphrase: TESTNET.passphrase })
          .addOperation(
            Operation.payment({
              destination: address,
              asset: new Asset(config.deployment.asset.code, config.deployment.asset.issuer),
              amount: config.faucetAmount,
            }),
          )
          .setTimeout(60)
          .build();
        tx.sign(config.anchor);
        const sent = await rpcServer.sendTransaction(tx);
        if (sent.status === "ERROR") throw new Error("payment failed (does the account trust USDC?)");
        for (let i = 0; i < 30; i++) {
          const got = await rpcServer.getTransaction(sent.hash);
          if (got.status === "SUCCESS") return sent.hash;
          if (got.status === "FAILED") throw new Error("payment failed");
          await new Promise((r) => setTimeout(r, 1000));
        }
        return sent.hash;
      });
      res.json({ hash, amount: config.faucetAmount });
    } catch (e) {
      delete db.faucet[address];
      save();
      res.status(400).json({ error: (e as Error).message });
    }
  });

  return r;
}

