/**
 * SEP-24 hosted deposit and withdrawal. This is what makes the whole agent
 * network look like one anchor to any Stellar wallet.
 *
 * Withdrawal (cash out), as a wallet sees it:
 *   1. POST /transactions/withdraw/interactive -> URL of our hosted page.
 *   2. The user picks an amount, payout method and agent on that page.
 *   3. Status becomes pending_user_transfer_start; the wallet pays USDC to
 *      `withdraw_anchor_account` with `withdraw_memo`.
 *   4. We see the payment and lock it in Soroban escrow for the user, backed
 *      by the agent's bond. The agent sends local money.
 *   5. The user confirms on the hosted page; the release is signed and the
 *      agent is paid. If the agent never pays, the escrow refunds the user's
 *      own account after the deadline.
 *
 * Deposit (cash in): the user picks an agent, the agent locks USDC in escrow
 * for the user's account, the user hands over local money, the agent
 * releases.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { Router, type Response } from "express";
import { Horizon } from "@stellar/stellar-sdk";
import {
  METHOD,
  quote as fxQuote,
  REFERENCE_RATES,
  sha256,
  TESTNET,
  toUnits,
  type MethodKey,
  type TradeView,
} from "@openanchor/shared";
import { config } from "./config.ts";
import { send, submitAs } from "./chain.ts";
import { agents, disputes, events, refreshAgent, refreshTrade, trades } from "./indexer.ts";
import { match } from "./matching.ts";
import { requireAuth, type AuthedRequest } from "./sep10.ts";
import { db, recordTradeTx, save, tradeMeta, type Sep24Tx } from "./store.ts";
import { track } from "./background.ts";

const horizon = new Horizon.Server(TESTNET.horizonUrl);
const MIN = "1";
const PAYMENT_WINDOW_SECS = 30 * 60;

type Tx = Sep24Tx & { viewToken: string };

const usdcAssetId = () => `stellar:${config.deployment.asset.code}:${config.deployment.asset.issuer}`;
const now = () => new Date().toISOString();
const interactiveUrl = (t: Tx) => `${config.publicUrl}/ramp/${t.id}?t=${t.viewToken}`;

function txs(): Record<string, Tx> {
  return db.sep24 as Record<string, Tx>;
}

function update(t: Tx, patch: Partial<Tx>) {
  const changed = Object.entries(patch).some(([k, v]) => k !== "completedAt" && t[k as keyof Tx] !== v);
  if (!changed) return;
  const firstCompleted = t.completedAt;
  Object.assign(t, patch, { updatedAt: now() });
  if (firstCompleted) t.completedAt = firstCompleted; // keep the first completion time
  save();
}

/** SEP-24 transaction object, as wallets expect it. */
export function toJson(t: Tx) {
  const fiat = t.currency ? `iso4217:${t.currency}` : undefined;
  const out: Record<string, unknown> = {
    id: t.id,
    kind: t.kind,
    status: t.status,
    more_info_url: interactiveUrl(t),
    started_at: t.startedAt,
    updated_at: t.updatedAt,
    completed_at: t.completedAt ?? null,
    stellar_transaction_id: t.stellarTxId ?? null,
    external_transaction_id: t.tradeId ? `escrow-trade-${t.tradeId}` : null,
    message: t.message ?? null,
    refunded: t.status === "refunded",
  };
  if (t.kind === "withdrawal") {
    Object.assign(out, {
      amount_in: t.amount ?? null,
      amount_in_asset: usdcAssetId(),
      amount_out: t.localAmount ?? null,
      amount_out_asset: fiat ?? null,
      amount_fee: t.fee ?? null,
      amount_fee_asset: usdcAssetId(),
      from: t.account,
      to: t.agent ?? null,
      withdraw_anchor_account: t.status === "incomplete" ? null : config.deployment.accounts.anchor,
      withdraw_memo: t.status === "incomplete" ? null : t.memo,
      withdraw_memo_type: "text",
    });
  } else {
    Object.assign(out, {
      amount_in: t.localAmount ?? null,
      amount_in_asset: fiat ?? null,
      amount_out: t.amount ?? null,
      amount_out_asset: usdcAssetId(),
      amount_fee: t.fee ?? null,
      amount_fee_asset: usdcAssetId(),
      from: t.agent ?? null,
      to: t.account,
    });
  }
  if (t.status === "refunded" && t.refundTxHash) {
    out.refunds = {
      amount_refunded: t.amount,
      amount_fee: "0",
      payments: [{ id: t.refundTxHash, id_type: "stellar", amount: t.amount, fee: "0" }],
    };
  }
  return out;
}

function createTx(kind: Tx["kind"], account: string, amount?: string): Tx {
  const t: Tx = {
    id: randomUUID(),
    kind,
    status: "incomplete",
    account,
    amount: amount && Number(amount) > 0 ? Number(amount).toFixed(2) : undefined,
    memo: `oa-${randomBytes(6).toString("hex")}`,
    viewToken: randomBytes(16).toString("hex"),
    startedAt: now(),
    updatedAt: now(),
  };
  txs()[t.id] = t;
  save();
  return t;
}

function viewable(id: string, token: unknown, res: Response): Tx | undefined {
  const t = txs()[id];
  if (!t || t.viewToken !== token) {
    res.status(404).json({ error: "transaction not found" });
    return undefined;
  }
  return t;
}

// ----- status mapping from the escrow trade -----

function syncFromTrade(trade: TradeView) {
  const t = Object.values(txs()).find((x) => x.tradeId === trade.id);
  if (!t) return;
  const agentName = agents.get(trade.agent)?.name ?? "the agent";
  const meta = tradeMeta(trade.id);
  if (t.kind === "withdrawal") {
    const map: Record<string, Partial<Tx>> = {
      open: { status: "pending_anchor", message: `USDC locked in escrow. Waiting for ${agentName} to accept.` },
      accepted: { status: "pending_external", message: `${agentName} is sending your money.` },
      paid: {
        status: "pending_user",
        message: `${agentName} says the money is sent. Confirm on the OpenAnchor page once it arrives.`,
      },
      released: { status: "completed", completedAt: now(), message: "Trade complete. USDC released to the agent." },
      refunded: {
        status: "refunded",
        completedAt: now(),
        refundTxHash: meta.txs?.refund,
        message: "The agent didn't pay in time. Your USDC was refunded from escrow.",
      },
      disputed: { status: "pending_anchor", message: "Dispute open. The trade is frozen until the arbiter rules." },
    };
    if (trade.status === "resolved") {
      const userWon = disputes.get(trade.id)?.ruling === "user_wins";
      update(t, {
        status: userWon ? "refunded" : "completed",
        completedAt: now(),
        refundTxHash: meta.txs?.ruling,
        message: userWon ? "Dispute won: refunded from escrow plus the agent's slashed bond." : "Dispute ruled for the agent.",
      });
    } else if (map[trade.status]) update(t, map[trade.status]);
  } else {
    const map: Record<string, Partial<Tx>> = {
      accepted: {
        status: "pending_user_transfer_start",
        message: `${agentName} locked your USDC in escrow. Hand over ${t.localAmount} ${t.currency}, then confirm on the OpenAnchor page.`,
      },
      paid: { status: "pending_anchor", message: `Waiting for ${agentName} to confirm your payment.` },
      released: {
        status: "completed",
        completedAt: now(),
        stellarTxId: meta.txs?.release,
        message: "USDC released to your account.",
      },
      refunded: { status: "expired", completedAt: now(), message: "The deposit expired before payment." },
      disputed: { status: "pending_anchor", message: "Dispute open." },
    };
    if (map[trade.status]) update(t, map[trade.status]);
  }
}

// ----- withdrawals: watch the anchor account for incoming USDC -----

async function pollPayments() {
  const anchor = config.deployment.accounts.anchor;
  if (!db.horizonCursor) {
    // First run: start after the most recent payment, so old ones are ignored.
    const latest = await horizon.payments().forAccount(anchor).order("desc").limit(1).call();
    db.horizonCursor = latest.records[0]?.paging_token ?? "0";
    save();
  }
  const page = await horizon
    .payments()
    .forAccount(anchor)
    .order("asc")
    .limit(50)
    .join("transactions")
    .cursor(db.horizonCursor)
    .call();
  for (const p of page.records) {
    db.horizonCursor = p.paging_token;
    if (p.type !== "payment" || p.to !== anchor) continue;
    if (p.asset_code !== config.deployment.asset.code || p.asset_issuer !== config.deployment.asset.issuer) continue;
    const tx = await (p as unknown as { transaction: () => Promise<{ memo?: string; hash: string }> }).transaction();
    const t = Object.values(txs()).find(
      (x) => x.kind === "withdrawal" && x.status === "pending_user_transfer_start" && x.memo === tx.memo,
    );
    if (!t) continue;
    update(t, { status: "pending_anchor", stellarTxId: tx.hash, message: "Payment received. Locking it in escrow." });
    if (toUnits(p.amount) < toUnits(t.amount!)) {
      update(t, { status: "error", message: `Received ${p.amount} USDC, expected ${t.amount}.` });
      continue;
    }
    await openWithdrawalTrade(t).catch((e) => update(t, { status: "error", message: `Escrow failed: ${e.message}` }));
  }
  save();
}

async function openWithdrawalTrade(t: Tx) {
  const quoteHash = sha256(JSON.stringify({ sep24: t.id, amount: t.amount, local: t.localAmount, currency: t.currency }));
  const r = await submitAs(config.anchor, async (c) =>
    send<bigint>(
      await c.escrow.open_trade({
        kind: 0,
        funder: config.anchor.publicKey(),
        user: t.account,
        agent: t.agent,
        amount: toUnits(t.amount!),
        method: METHOD[t.method as MethodKey],
        rate_bps: agents.get(t.agent!)?.rateBps ?? 0,
        quote_hash: quoteHash,
        window_secs: BigInt(PAYMENT_WINDOW_SECS),
      }),
    ),
  );
  const tradeId = Number(r.result);
  Object.assign(tradeMeta(tradeId), { currency: t.currency, localAmount: t.localAmount, fee: t.fee, sep24Id: t.id, payoutDetails: t.payoutDetails });
  recordTradeTx(tradeId, "open", r.hash);
  update(t, { tradeId, openTxHash: r.hash });
  syncFromTrade(await refreshTrade(tradeId));
  await refreshAgent(t.agent!);
}

// ----- deposits: a bot agent locks USDC for the user -----

async function openDepositTrade(t: Tx) {
  const kp = config.botKeys()[t.agent!];
  if (!kp) return; // A real agent accepts it from agent mode instead.
  const quoteHash = sha256(JSON.stringify({ sep24: t.id, amount: t.amount, local: t.localAmount, currency: t.currency }));
  const r = await submitAs(kp, async (c) =>
    send<bigint>(
      await c.escrow.open_trade({
        kind: 1,
        funder: kp.publicKey(),
        user: t.account,
        agent: kp.publicKey(),
        amount: toUnits(t.amount!),
        method: METHOD[t.method as MethodKey],
        rate_bps: agents.get(t.agent!)?.rateBps ?? 0,
        quote_hash: quoteHash,
        window_secs: BigInt(PAYMENT_WINDOW_SECS),
      }),
    ),
  );
  const tradeId = Number(r.result);
  Object.assign(tradeMeta(tradeId), { currency: t.currency, localAmount: t.localAmount, fee: t.fee, sep24Id: t.id });
  recordTradeTx(tradeId, "open", r.hash);
  update(t, { tradeId, openTxHash: r.hash });
  syncFromTrade(await refreshTrade(tradeId));
}

// Keep SEP-24 statuses in step with the escrow, whoever notices the change.
events.on("trade", (t: TradeView) => syncFromTrade(t));

/** Deposits: once the user says they handed over the cash, an honest bot agent counts it and releases. */
async function releasePaidDeposits() {
  const work: Promise<unknown>[] = [];
  for (const t of Object.values(txs())) {
    if (t.kind !== "deposit" || !t.paidAt || !t.tradeId || t.status !== "pending_anchor") continue;
    if (Date.now() - Date.parse(t.paidAt) < config.botDelayMs) continue;
    const trade = trades.get(t.tradeId);
    if (!trade || !["open", "accepted", "paid"].includes(trade.status)) continue;
    const kp = config.botKeys()[t.agent!];
    if (!kp || agents.get(t.agent!)?.profile?.bot !== "honest" || releasing.has(t.id)) continue;
    releasing.add(t.id);
    work.push(
      submitAs(kp, async (c) => send(await c.escrow.release({ id: BigInt(t.tradeId!) })))
        .then(async (out) => {
          recordTradeTx(t.tradeId!, "release", out.hash);
          syncFromTrade(await refreshTrade(t.tradeId!));
        })
        .catch((e) => {
          releasing.delete(t.id);
          console.warn("deposit release failed", (e as Error).message);
        }),
    );
  }
  await Promise.all(work);
}
const releasing = new Set<string>();

/** One pass of the SEP-24 background work: incoming payments and deposit releases. */
export async function sep24Tick() {
  await pollPayments().catch((e) => console.warn("sep24 payments:", (e as Error).message));
  await releasePaidDeposits();
}

export function startSep24Workers() {
  let busy = false;
  return setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await sep24Tick();
    } finally {
      busy = false;
    }
  }, 4000);
}

/** Apply the user's choices from the hosted page and move the flow on. */
function submitDetails(t: Tx, b: Record<string, unknown>): { status: number; error: string } | undefined {
  if (t.status !== "incomplete") return { status: 409, error: "already submitted" };
  const amount = String(b.amount ?? "");
  const currency = String(b.currency ?? "");
  const method = String(b.method ?? "") as MethodKey;
  const a = agents.get(String(b.agent ?? ""));
  if (!a || !REFERENCE_RATES[currency] || !METHOD[method] || !(Number(amount) >= Number(MIN))) {
    return { status: 400, error: "amount, currency, method and a valid agent are required" };
  }
  if (a.address === t.account) return { status: 400, error: "You can't trade with yourself" };
  if (toUnits(a.maxTrade) < toUnits(Number(amount).toFixed(7))) {
    return { status: 400, error: "That agent's free bond no longer covers this amount" };
  }
  const q = fxQuote(t.kind === "withdrawal" ? "cash_out" : "cash_in", Number(amount).toFixed(7), currency, a.rateBps);
  update(t, {
    amount: Number(amount).toFixed(2),
    currency,
    method,
    agent: a.address,
    localAmount: q.local,
    fee: Number(q.fee).toFixed(2),
    payoutDetails: b.payoutDetails ? String(b.payoutDetails).slice(0, 200) : undefined,
    status: t.kind === "withdrawal" ? "pending_user_transfer_start" : "pending_anchor",
    message:
      t.kind === "withdrawal"
        ? `Send ${Number(amount).toFixed(2)} USDC with memo ${t.memo}. It goes straight into escrow.`
        : `Waiting for ${a.name} to lock your USDC in escrow.`,
  });
  if (t.kind === "deposit") {
    track(openDepositTrade(t).catch((e) => update(t, { status: "error", message: `Agent couldn't lock USDC: ${e.message}` })));
  }
  return undefined;
}

/**
 * Cash in from the OpenAnchor app itself. Same flow as a SEP-24 deposit:
 * the agent locks USDC in escrow for the user, the user hands over cash,
 * the agent releases.
 */
export function startCashIn(b: Record<string, unknown>): { id: string; t: string } | { status: number; error: string } {
  const account = String(b.account ?? "");
  if (!/^G[A-Z2-7]{55}$/.test(account)) return { status: 400, error: "account required" };
  const t = createTx("deposit", account, String(b.amount ?? ""));
  const err = submitDetails(t, b);
  if (err) {
    delete txs()[t.id];
    save();
    return err;
  }
  return { id: t.id, t: t.viewToken };
}

// ----- router -----

export function sep24Router() {
  const r = Router();
  const assetInfo = { enabled: true, min_amount: Number(MIN), max_amount: Number(config.deployment.limits.verified) };

  r.get("/info", (_req, res) => {
    res.json({
      deposit: { [config.deployment.asset.code]: assetInfo },
      withdraw: { [config.deployment.asset.code]: assetInfo },
      fee: { enabled: false, description: "Each agent sets its own spread, shown before you pick." },
      features: { account_creation: false, claimable_balances: false },
    });
  });

  const start = (kind: Tx["kind"]) => (req: AuthedRequest, res: Response) => {
    const b = { ...(req.query ?? {}), ...(req.body ?? {}) } as Record<string, string>;
    if (b.asset_code && b.asset_code !== config.deployment.asset.code) {
      return res.status(400).json({ error: `Only ${config.deployment.asset.code} is supported` });
    }
    if (b.account && b.account !== req.account) {
      return res.status(403).json({ error: "account must match the authenticated account" });
    }
    const t = createTx(kind, req.account!, b.amount);
    res.json({ type: "interactive_customer_info_needed", url: interactiveUrl(t), id: t.id });
  };
  r.post("/transactions/withdraw/interactive", requireAuth, start("withdrawal"));
  r.post("/transactions/deposit/interactive", requireAuth, start("deposit"));

  r.get("/transaction", requireAuth, (req: AuthedRequest, res) => {
    const q = req.query as Record<string, string>;
    const t = Object.values(txs()).find(
      (x) =>
        x.account === req.account &&
        ((q.id && x.id === q.id) ||
          (q.stellar_transaction_id && x.stellarTxId === q.stellar_transaction_id) ||
          (q.external_transaction_id && `escrow-trade-${x.tradeId}` === q.external_transaction_id)),
    );
    if (!t) return res.status(404).json({ error: "transaction not found" });
    res.json({ transaction: toJson(t) });
  });

  r.get("/transactions", requireAuth, (req: AuthedRequest, res) => {
    const q = req.query as Record<string, string>;
    const limit = Math.min(Number(q.limit ?? 50), 200);
    const list = Object.values(txs())
      .filter((x) => x.account === req.account && (!q.kind || x.kind === q.kind))
      .filter((x) => !q.no_older_than || x.startedAt >= q.no_older_than)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, limit);
    res.json({ transactions: list.map(toJson) });
  });

  // ----- hosted interactive flow (called by the web app's /ramp page) -----

  r.get("/interactive/:id", (req, res) => {
    const t = viewable(String(req.params.id), req.query.t, res);
    if (!t) return;
    const trade = t.tradeId ? trades.get(t.tradeId) : undefined;
    res.json({ transaction: toJson(t), raw: { ...t, viewToken: undefined }, trade });
  });

  r.get("/interactive/:id/agents", (req, res) => {
    const t = viewable(String(req.params.id), req.query.t, res);
    if (!t) return;
    const q = req.query as Record<string, string>;
    res.json({
      agents: match({ amount: q.amount, method: q.method as MethodKey, currency: q.currency, sort: q.sort as never, exclude: t.account }),
    });
  });

  r.post("/interactive/:id/submit", async (req, res) => {
    const t = viewable(String(req.params.id), req.query.t, res);
    if (!t) return;
    const err = submitDetails(t, req.body ?? {});
    if (err) return res.status(err.status).json({ error: err.error });
    res.json({ transaction: toJson(t) });
  });

  /** Withdrawal: the user says the local money arrived. The anchor (funder) signs the release. */
  r.post("/interactive/:id/confirm", async (req, res) => {
    const t = viewable(String(req.params.id), req.query.t, res);
    if (!t) return;
    if (t.kind !== "withdrawal" || !t.tradeId) return res.status(409).json({ error: "nothing to confirm yet" });
    try {
      const out = await submitAs(config.anchor, async (c) => send(await c.escrow.release({ id: BigInt(t.tradeId!) })));
      recordTradeTx(t.tradeId, "release", out.hash);
      update(t, { releaseTxHash: out.hash });
      syncFromTrade(await refreshTrade(t.tradeId));
      await refreshAgent(t.agent!);
      res.json({ transaction: toJson(t), hash: out.hash });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  /** Deposit: the user says they handed over the cash. */
  r.post("/interactive/:id/paid", async (req, res) => {
    const t = viewable(String(req.params.id), req.query.t, res);
    if (!t) return;
    if (t.kind !== "deposit" || !t.tradeId) return res.status(409).json({ error: "nothing to confirm yet" });
    update(t, { status: "pending_anchor", paidAt: t.paidAt ?? now(), message: `Waiting for ${agents.get(t.agent!)?.name} to count it and release.` });
    // A seeded honest agent releases after the bot delay (sep24Tick); a real agent releases from agent mode.
    res.json({ transaction: toJson(t) });
  });

  /** Withdrawal: the anchor (funder) opens a dispute for the wallet user. */
  r.post("/interactive/:id/dispute", async (req, res) => {
    const t = viewable(String(req.params.id), req.query.t, res);
    if (!t) return;
    if (!t.tradeId) return res.status(409).json({ error: "no trade yet" });
    const reason = Math.max(0, Math.min(3, Number(req.body?.reason ?? 0)));
    const text = String(req.body?.text ?? "").slice(0, 2000);
    const hash = sha256(JSON.stringify({ trade: t.tradeId, by: t.account, text, at: Date.now() }));
    try {
      const out = await submitAs(config.anchor, async (c) =>
        send(
          await c.disputes.open_dispute({
            trade_id: BigInt(t.tradeId!),
            opener: config.anchor.publicKey(),
            reason,
            evidence_hash: hash,
          }),
        ),
      );
      db.evidence[hash.toString("hex")] = { hash: hash.toString("hex"), tradeId: t.tradeId, party: t.account, text, at: now() };
      recordTradeTx(t.tradeId, "dispute", out.hash);
      syncFromTrade(await refreshTrade(t.tradeId));
      res.json({ transaction: toJson(t), hash: out.hash });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  return r;
}
