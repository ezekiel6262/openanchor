/**
 * Point of sale. A merchant (any wallet, agent or not) types a price in local
 * money; the anchor prices it in USDC at the live rate and returns a signed
 * SEP-7 pay request. The customer's wallet pays the merchant directly, with the
 * charge's memo; nothing passes through OpenAnchor. The charge is marked paid
 * when Horizon shows a USDC payment to the merchant with that memo.
 */
import { randomBytes } from "node:crypto";
import { Router } from "express";
import { Horizon, StrKey } from "@stellar/stellar-sdk";
import { REFERENCE_RATES, TESTNET, formatLocal, payUri } from "@openanchor/shared";
import { config } from "./config.ts";
import { agents } from "./indexer.ts";
import { ensureRates } from "./fx.ts";
import { requireAuth, type AuthedRequest } from "./sep10.ts";
import { db, save, type Charge } from "./store.ts";

const horizon = new Horizon.Server(TESTNET.horizonUrl);
const VALID_SECS = 15 * 60;

/** USDC for a local price, rounded up to the asset's 7 decimals. */
export function usdcFor(local: number, rate: number): string {
  return (Math.ceil((local / rate) * 1e7) / 1e7).toFixed(7);
}

const units = (s: string) => BigInt(s.replace(".", "").padEnd(s.indexOf(".") + 8, "0"));

/** Look on Horizon for the customer's payment; marks the charge paid if found. */
export async function checkCharge(c: Charge): Promise<Charge> {
  if (c.status === "paid") return c;
  const { asset } = config.deployment;
  const page = await horizon.payments().forAccount(c.merchant).order("desc").limit(50).join("transactions").call();
  for (const p of page.records as unknown as Array<Record<string, unknown> & { transaction_attr?: { memo?: string; memo_type?: string; created_at?: string } }>) {
    const type = String(p.type);
    if (!["payment", "path_payment_strict_receive", "path_payment_strict_send"].includes(type)) continue;
    if (p.to !== c.merchant || p.asset_code !== asset.code || p.asset_issuer !== asset.issuer) continue;
    const tx = p.transaction_attr;
    if (!tx || tx.memo_type !== "text" || tx.memo !== c.memo) continue;
    if (units(Number(p.amount).toFixed(7)) < units(c.amount)) continue;
    Object.assign(c, { status: "paid", paidTx: String(p.transaction_hash), payer: String(p.from), paidAt: Math.floor(Date.parse(String(p.created_at)) / 1000) });
    save();
    break;
  }
  return c;
}

export function chargesRouter() {
  const r = Router();

  r.post("/charges", requireAuth, async (req: AuthedRequest, res) => {
    const merchant = String(req.account);
    const b = (req.body ?? {}) as Record<string, unknown>;
    const currency = String(b.currency ?? "NGN");
    const local = Number(b.local);
    if (!REFERENCE_RATES[currency]) return res.status(400).json({ error: "unsupported currency" });
    if (!(local > 0) || local > 1e9) return res.status(400).json({ error: "enter a price" });
    await ensureRates();
    const rate = REFERENCE_RATES[currency].rate;
    if (!(rate > 0)) return res.status(503).json({ error: `No live ${currency} rate yet` });
    const amount = usdcFor(local, rate);
    if (Number(amount) < 0.01) return res.status(400).json({ error: "The price is under 0.01 USDC" });

    // The merchant must be able to receive USDC.
    const acc = await horizon.loadAccount(merchant).catch(() => null);
    const { asset } = config.deployment;
    if (!acc?.balances.some((x) => "asset_code" in x && x.asset_code === asset.code && x.asset_issuer === asset.issuer)) {
      return res.status(400).json({ error: "This wallet can't receive USDC yet (no trustline)" });
    }

    const merchantName = String(agents.get(merchant)?.name ?? b.name ?? "").replace(/\s+/g, " ").trim().slice(0, 40) || "Merchant";
    const note = b.note ? String(b.note).replace(/\s+/g, " ").trim().slice(0, 60) : undefined;
    const id = randomBytes(8).toString("hex");
    const memo = `oa-pay-${id.slice(0, 10)}`;
    const now = Math.floor(Date.now() / 1000);
    const price = formatLocal(local.toFixed(2), currency);
    const uri = payUri(
      { destination: merchant, amount, assetCode: asset.code, assetIssuer: asset.issuer, memo, memoType: "MEMO_TEXT",
        msg: `${merchantName}: ${price}${note ? ` · ${note}` : ""}`, originDomain: config.homeDomain },
      config.sep10,
    );
    const c: Charge = { id, merchant, merchantName, local: local.toFixed(2), currency, amount, rate, note, memo, uri, createdAt: now, expiresAt: now + VALID_SECS, status: "pending" };
    db.charges[id] = c;
    save();
    res.json({ charge: c });
  });

  r.get("/charges/:id", async (req, res) => {
    const c = db.charges[String(req.params.id)];
    if (!c) return res.status(404).json({ error: "no such charge" });
    res.json({ charge: await checkCharge(c).catch(() => c) });
  });

  /**
   * The charge a payment memo belongs to. A paying wallet knows only the link,
   * so this is how it finds its receipt (and makes sure the sale is recorded
   * even if the merchant's screen was closed).
   */
  r.get("/charges/memo/:memo", async (req, res) => {
    const memo = String(req.params.memo);
    const c = Object.values(db.charges).find((x) => x.memo === memo);
    if (!c) return res.status(404).json({ error: "no such charge" });
    res.json({ charge: await checkCharge(c).catch(() => c) });
  });

  /** Paid charges: a merchant's sales (?merchant=) or a customer's purchases (?payer=). */
  r.get("/charges", (req, res) => {
    const m = String(req.query.merchant ?? "");
    const p = String(req.query.payer ?? "");
    const key = StrKey.isValidEd25519PublicKey(m) ? m : StrKey.isValidEd25519PublicKey(p) ? p : null;
    if (!key) return res.status(400).json({ error: "merchant or payer address required" });
    const list = Object.values(db.charges)
      .filter((c) => c.status === "paid" && (key === m ? c.merchant === m : c.payer === p))
      .sort((a, b) => (b.paidAt ?? 0) - (a.paidAt ?? 0))
      .slice(0, 20);
    res.json({ charges: list });
  });

  return r;
}
