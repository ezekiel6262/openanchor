/** USDC on Stellar has 7 decimals. All contract amounts are i128 stroops. */
export const DECIMALS = 7;
const SCALE = 10n ** BigInt(DECIMALS);

/** "200.5" -> 2005000000n. Rejects more than 7 decimals and negatives. */
export function toUnits(amount: string | number): bigint {
  const s = typeof amount === "number" ? amount.toFixed(DECIMALS) : amount.trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error(`Invalid amount: ${amount}`);
  const [whole, frac = ""] = s.split(".");
  if (frac.replace(/0+$/, "").length > DECIMALS) throw new Error(`Too many decimals: ${amount}`);
  return BigInt(whole) * SCALE + BigInt((frac + "0".repeat(DECIMALS)).slice(0, DECIMALS));
}

/** 2005000000n -> "200.5" */
export function fromUnits(units: bigint | number | string): string {
  const v = BigInt(units);
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const whole = abs / SCALE;
  const frac = (abs % SCALE).toString().padStart(DECIMALS, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? "." + frac : ""}`;
}

/** 2005000000n -> "200.50" with thousands separators. */
export function formatUsdc(units: bigint | number | string, digits = 2): string {
  const n = Number(fromUnits(units));
  return n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
