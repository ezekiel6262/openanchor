/**
 * Live FX rates for quotes. Fetched from a public mid-market feed
 * (open.er-api.com, refreshed daily by the provider), cached in the store so
 * every instance prices with the same rates, and re-fetched every 30 minutes.
 */
import { REFERENCE_RATES, ratesLoaded, setRates } from "@openanchor/shared";
import { db, save, type FxRates } from "./store.ts";

const FEED = process.env.FX_FEED_URL ?? "https://open.er-api.com/v6/latest/USD";
const TTL_MS = 30 * 60 * 1000;
let inflight: Promise<void> | undefined;

function apply(fx: FxRates) {
  setRates(fx.rates, fx.asOf);
}

async function fetchRates(): Promise<void> {
  const r = await fetch(FEED, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`FX feed ${r.status}`);
  const body = (await r.json()) as { result?: string; rates?: Record<string, number>; time_last_update_unix?: number };
  if (body.result !== "success" || !body.rates) throw new Error("FX feed returned no rates");
  const rates: Record<string, number> = {};
  for (const code of Object.keys(REFERENCE_RATES)) {
    const v = Number(body.rates[code]);
    if (v > 0) rates[code] = v;
  }
  const fx: FxRates = {
    rates,
    asOf: new Date((body.time_last_update_unix ?? Date.now() / 1000) * 1000).toISOString(),
    fetchedAt: Date.now(),
    source: new URL(FEED).host,
  };
  db.fx.latest = fx;
  save();
  apply(fx);
}

/** Make sure live rates are loaded; waits only when there are none at all. */
export async function ensureRates(): Promise<void> {
  const cached = db.fx.latest;
  if (cached) apply(cached);
  if (cached && Date.now() - cached.fetchedAt < TTL_MS) return;
  inflight ??= fetchRates()
    .catch((e) => console.warn("fx:", (e as Error).message))
    .finally(() => (inflight = undefined));
  if (!ratesLoaded()) await inflight;
}

export function currentRates() {
  const fx = db.fx.latest;
  return {
    rates: Object.fromEntries(Object.entries(REFERENCE_RATES).map(([c, v]) => [c, v.rate])),
    asOf: fx?.asOf,
    source: fx?.source,
  };
}
