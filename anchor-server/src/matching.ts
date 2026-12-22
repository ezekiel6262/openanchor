/**
 * Agent matching: which bonded agents can serve a trade, and in what order.
 * Only agents whose free bond (within their tier limit) covers the amount
 * are ever shown. This is the same rule the escrow contract enforces.
 */
import { REFERENCE_RATES, toUnits, type AgentView, type MethodKey } from "@openanchor/shared";
import { config } from "./config.ts";
import { agents } from "./indexer.ts";
import { db } from "./store.ts";

export type Sort = "best_rate" | "fastest" | "highest_bond";

export interface MatchQuery {
  amount?: string;
  method?: MethodKey;
  currency?: string;
  sort?: Sort;
  exclude?: string;
}

export function match(q: MatchQuery): AgentView[] {
  const country = q.currency ? REFERENCE_RATES[q.currency]?.country : undefined;
  const need = q.amount ? toUnits(q.amount) : 0n;
  const list = [...agents.values()].filter(
    (a) =>
      a.online &&
      !config.delistedAgents.has(a.address) &&
      // A cash meetup needs somewhere to meet: only agents with a published cash point.
      (q.method !== "cash" || !!db.cashPoints?.[a.address]) &&
      a.address !== q.exclude &&
      (!country || a.country === country) &&
      (!q.method || a.methods.includes(q.method)) &&
      toUnits(a.maxTrade) >= need &&
      toUnits(a.maxTrade) > 0n,
  );
  const sorters: Record<Sort, (a: AgentView, b: AgentView) => number> = {
    best_rate: (a, b) => a.rateBps - b.rateBps,
    fastest: (a, b) => (a.profile?.avgPayMins ?? 99) - (b.profile?.avgPayMins ?? 99),
    highest_bond: (a, b) => Number(b.bond) - Number(a.bond),
  };
  return list.sort(sorters[q.sort ?? "best_rate"]);
}

export function bestRateBps(currency: string, amount?: string, method?: MethodKey): number | undefined {
  return match({ currency, amount, method, sort: "best_rate" })[0]?.rateBps;
}
