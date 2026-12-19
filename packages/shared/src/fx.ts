import { toUnits, fromUnits } from "./amounts.ts";

/**
 * Reference mid-market rates, local currency per 1 USD. On testnet these are
 * fixed demo rates (the brief's SEP-38 fallback); production would pull a
 * price feed. Agents quote around this rate using their spread.
 */
export const REFERENCE_RATES: Record<string, { rate: number; name: string; country: string }> = {
  NGN: { rate: 1550, name: "Nigerian naira", country: "NG" },
  KES: { rate: 129, name: "Kenyan shilling", country: "KE" },
  GHS: { rate: 15.4, name: "Ghanaian cedi", country: "GH" },
  ZAR: { rate: 18.2, name: "South African rand", country: "ZA" },
  PHP: { rate: 58.5, name: "Philippine peso", country: "PH" },
  INR: { rate: 85.2, name: "Indian rupee", country: "IN" },
  MXN: { rate: 19.6, name: "Mexican peso", country: "MX" },
  BRL: { rate: 5.9, name: "Brazilian real", country: "BR" },
};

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
