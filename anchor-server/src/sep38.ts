/**
 * SEP-38 quotes. Prices come from the live agent network: the best online
 * agent's spread around a reference rate (fixed demo rates on testnet).
 */
import { randomUUID } from "node:crypto";
import { Router } from "express";
import { quote as fxQuote, REFERENCE_RATES } from "@openanchor/shared";
import { config } from "./config.ts";
import { requireAuth, type AuthedRequest } from "./sep10.ts";
import { bestRateBps } from "./matching.ts";
import { db, save } from "./store.ts";

const QUOTE_TTL_SECS = 10 * 60;
const usdcAsset = () => `stellar:${config.deployment.asset.code}:${config.deployment.asset.issuer}`;
const DELIVERY = [
  { name: "bank", description: "Bank transfer" },
  { name: "mobile_money", description: "Mobile money" },
  { name: "cash", description: "Cash meetup with the agent" },
];

interface Priced {
  sellAsset: string;
  buyAsset: string;
  sellAmount: string;
  buyAmount: string;
  price: string;
  totalPrice: string;
  fee: { total: string; asset: string };
}

/** Price a USDC <-> fiat swap in either direction. */
export function price(q: {
  sell_asset: string;
  buy_asset: string;
  sell_amount?: string;
  buy_amount?: string;
  delivery?: string;
}): Priced {
  const usdc = usdcAsset();
  const fiatOf = (a: string) => (a.startsWith("iso4217:") ? a.slice(8) : undefined);
  const sellingUsdc = q.sell_asset === usdc;
  const fiat = sellingUsdc ? fiatOf(q.buy_asset) : fiatOf(q.sell_asset);
  if (!fiat || !REFERENCE_RATES[fiat]) throw new Error("Unsupported asset pair");
  if (!sellingUsdc && q.buy_asset !== usdc) throw new Error("One side must be USDC");
  const method = (q.delivery as "bank" | "mobile_money" | "cash" | undefined) || undefined;
  const ref = REFERENCE_RATES[fiat].rate;
  const bps = bestRateBps(fiat, undefined, method) ?? 100;

  if (sellingUsdc) {
    // Cash out: sell USDC, buy fiat.
    const usdcAmt = q.sell_amount ?? (Number(q.buy_amount) / (ref * (1 - bps / 10_000))).toFixed(7);
    const fq = fxQuote("cash_out", Number(usdcAmt).toFixed(7), fiat, bps);
    return {
      sellAsset: q.sell_asset,
      buyAsset: q.buy_asset,
      sellAmount: Number(usdcAmt).toFixed(2),
      buyAmount: fq.local,
      price: (Number(usdcAmt) / Number(fq.local)).toFixed(10),
      totalPrice: (Number(usdcAmt) / Number(fq.local)).toFixed(10),
      fee: { total: Number(fq.fee).toFixed(2), asset: usdc },
    };
  }
  // Cash in: sell fiat, buy USDC.
  const usdcAmt = q.buy_amount ?? (Number(q.sell_amount) / (ref * (1 + bps / 10_000))).toFixed(7);
  const fq = fxQuote("cash_in", Number(usdcAmt).toFixed(7), fiat, bps);
  return {
    sellAsset: q.sell_asset,
    buyAsset: q.buy_asset,
    sellAmount: fq.local,
    buyAmount: Number(usdcAmt).toFixed(2),
    price: (Number(fq.local) / Number(usdcAmt)).toFixed(4),
    totalPrice: (Number(fq.local) / Number(usdcAmt)).toFixed(4),
    fee: { total: (Number(fq.fee) * ref).toFixed(2), asset: q.sell_asset },
  };
}

export function sep38Router() {
  const r = Router();

  r.get("/info", (_req, res) => {
    res.json({
      assets: [
        { asset: usdcAsset() },
        ...Object.entries(REFERENCE_RATES).map(([code, v]) => ({
          asset: `iso4217:${code}`,
          country_codes: [v.country],
          sell_delivery_methods: DELIVERY,
          buy_delivery_methods: DELIVERY,
        })),
      ],
    });
  });

  r.get("/prices", (req, res) => {
    const sell = String(req.query.sell_asset ?? "");
    const amount = String(req.query.sell_amount ?? "");
    if (!sell || !amount) return res.status(400).json({ error: "sell_asset and sell_amount are required" });
    try {
      const targets = sell === usdcAsset() ? Object.keys(REFERENCE_RATES).map((c) => `iso4217:${c}`) : [usdcAsset()];
      res.json({
        buy_assets: targets.map((buy) => {
          const p = price({ sell_asset: sell, buy_asset: buy, sell_amount: amount });
          return { asset: buy, price: p.price, decimals: buy.startsWith("stellar:") ? 7 : 2 };
        }),
      });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  r.get("/price", (req, res) => {
    const q = req.query as Record<string, string>;
    if (!q.sell_asset || !q.buy_asset || (!q.sell_amount === !q.buy_amount)) {
      return res.status(400).json({ error: "sell_asset, buy_asset and exactly one of sell_amount/buy_amount are required" });
    }
    try {
      const p = price({ ...q, sell_asset: q.sell_asset, buy_asset: q.buy_asset, delivery: q.sell_delivery_method ?? q.buy_delivery_method });
      res.json({
        total_price: p.totalPrice,
        price: p.price,
        sell_amount: p.sellAmount,
        buy_amount: p.buyAmount,
        fee: p.fee,
      });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  r.post("/quote", requireAuth, (req: AuthedRequest, res) => {
    const b = req.body ?? {};
    if (!b.sell_asset || !b.buy_asset || (!b.sell_amount === !b.buy_amount)) {
      return res.status(400).json({ error: "sell_asset, buy_asset and exactly one of sell_amount/buy_amount are required" });
    }
    try {
      const p = price({ ...b, delivery: b.sell_delivery_method ?? b.buy_delivery_method });
      const id = randomUUID();
      const expiresAt = new Date(Date.now() + QUOTE_TTL_SECS * 1000).toISOString();
      db.quotes[id] = { id, expiresAt, ...p, context: String(b.context ?? "sep24"), account: req.account! };
      save();
      res.status(201).json(quoteJson(id));
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  r.get("/quote/:id", requireAuth, (req: AuthedRequest, res) => {
    const q = db.quotes[String(req.params.id)];
    if (!q || q.account !== req.account) return res.status(404).json({ error: "quote not found" });
    res.json(quoteJson(q.id));
  });

  return r;
}

function quoteJson(id: string) {
  const q = db.quotes[id];
  return {
    id: q.id,
    expires_at: q.expiresAt,
    total_price: q.totalPrice,
    price: q.price,
    sell_asset: q.sellAsset,
    sell_amount: q.sellAmount,
    buy_asset: q.buyAsset,
    buy_amount: q.buyAmount,
    fee: q.fee,
  };
}
