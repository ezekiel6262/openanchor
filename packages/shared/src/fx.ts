import { toUnits, fromUnits } from "./amounts.ts";

/**
 * Supported local currencies and their live mid-market rate (local currency
 * per 1 USD). Rates start at 0 and are filled from a live FX feed: the anchor
 * server fetches them and the app loads them from /api/rates. A quote
 * refuses to price while a rate is missing.
 */
export const REFERENCE_RATES: Record<string, { rate: number; name: string; country: string }> = {
  NGN: { rate: 0, name: "Nigerian naira", country: "NG" },
  KES: { rate: 0, name: "Kenyan shilling", country: "KE" },
  GHS: { rate: 0, name: "Ghanaian cedi", country: "GH" },
  ZAR: { rate: 0, name: "South African rand", country: "ZA" },
  PHP: { rate: 0, name: "Philippine peso", country: "PH" },
  INR: { rate: 0, name: "Indian rupee", country: "IN" },
  MXN: { rate: 0, name: "Mexican peso", country: "MX" },
  BRL: { rate: 0, name: "Brazilian real", country: "BR" },
};

/** When the current rates were published by the feed (ISO time), if loaded. */
export let ratesAsOf: string | undefined;

/** Load live rates (local currency per 1 USD) for the supported currencies. */
export function setRates(rates: Record<string, number>, asOf?: string) {
  for (const [code, v] of Object.entries(REFERENCE_RATES)) {
    const r = Number(rates[code]);
    if (r > 0) v.rate = r;
  }
  ratesAsOf = asOf ?? ratesAsOf;
}

export function ratesLoaded(): boolean {
  return Object.values(REFERENCE_RATES).every((v) => v.rate > 0);
}

export interface Quote {
  /** USDC amount the user sends (cash out) or receives (cash in), decimal string. */
  usdc: string;
  currency: string;
  /** Agent fee in USDC, decimal string. */
  fee: string;
  rateBps: number;
  /** Local currency per 1 USDC after the agent's spread. */
  price: string;
  /** Local amount the user receives (cash out) or pays (cash in). */
  local: string;
}

/**
 * Cash out: user sends `usdc`, the agent keeps `rateBps` as fee, and pays the
 * rest in local money. Cash in: user pays local for `usdc` plus the fee.
 */
export function quote(kind: "cash_out" | "cash_in", usdc: string, currency: string, rateBps: number): Quote {
  const ref = REFERENCE_RATES[currency];
  if (!ref) throw new Error(`Unsupported currency ${currency}`);
  if (!(ref.rate > 0)) throw new Error(`No live ${currency} rate yet`);
  const units = toUnits(usdc);
  const feeUnits = (units * BigInt(rateBps) + 9_999n) / 10_000n; // round up
  const fee = fromUnits(feeUnits);
  const net = kind === "cash_out" ? units - feeUnits : units + feeUnits;
  const local = (Number(fromUnits(net)) * ref.rate).toFixed(2);
  const price = (kind === "cash_out" ? ref.rate * (1 - rateBps / 10_000) : ref.rate * (1 + rateBps / 10_000)).toFixed(4);
  return { usdc: fromUnits(units), currency, fee, rateBps, price, local };
}

export function formatLocal(amount: string | number, currency: string): string {
  const n = Number(amount);
  try {
    return n.toLocaleString("en-US", { style: "currency", currency, maximumFractionDigits: 2 });
  } catch {
    return `${n.toFixed(2)} ${currency}`;
  }
}
