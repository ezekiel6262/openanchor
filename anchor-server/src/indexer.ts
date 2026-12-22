/**
 * Mirrors the registry and escrow contracts into memory so the app and the
 * SEP endpoints can answer quickly. The chain is always the source of truth:
 * this is a cache that refreshes every few seconds.
 */
import { EventEmitter } from "node:events";
import {
  toAgentView,
  toDisputeView,
  toTradeView,
  type AgentView,
  type DisputeView,
  type TradeView,
} from "@openanchor/shared";
import { config } from "./config.ts";
import { reader } from "./chain.ts";
import { db } from "./store.ts";

const FINAL = new Set(["released", "refunded", "resolved"]);

export const agents = new Map<string, AgentView>();
export const trades = new Map<number, TradeView>();
export const disputes = new Map<number, DisputeView>();
export const events = new EventEmitter();
export let lastSync = 0;

/** The agent as shown to users: on-chain state plus its off-chain cash point, read fresh from the store. */
export function shown(a: AgentView): AgentView {
  const cashPoint = db.cashPoints?.[a.address];
  return cashPoint ? { ...a, profile: { ...(a.profile ?? { initials: initials(a.name) }), cashPoint } } : a;
}

export async function refreshAgent(address: string): Promise<AgentView> {
  const { registry } = await reader();
  const [a, max] = await Promise.all([
    registry.get_agent({ agent: address }).then((t: { result: unknown }) => t.result),
    registry.max_trade({ agent: address }).then((t: { result: bigint }) => t.result),
  ]);
  const view = toAgentView(address, a, BigInt(max));
  view.profile = { initials: initials(view.name) };
  const ratings = db.ratings[address];
  if (ratings?.length) {
    (view.profile as { rating?: number }).rating = ratings.reduce((s, r) => s + r.stars, 0) / ratings.length;
  }
  agents.set(address, view);
  return view;
}

export async function refreshTrade(id: number): Promise<TradeView> {
  const { escrow, disputes: dc } = await reader();
  const t = toTradeView((await escrow.get_trade({ id: BigInt(id) })).result);
  const prev = trades.get(id);
  trades.set(id, t);
  if (t.status === "disputed" || t.status === "resolved") {
    const d = await dc.get_dispute({ trade_id: BigInt(id) }).then((x: { result: unknown }) => x.result).catch(() => null);
    if (d) disputes.set(id, toDisputeView(d));
  }
  if (!prev || prev.status !== t.status) events.emit("trade", t, prev);
  return t;
}

export async function sync() {
  const { registry, escrow } = await reader();
  const list: string[] = (await registry.list_agents()).result;
  await Promise.all(list.map((a) => refreshAgent(a).catch((e) => console.warn("agent", a, e.message))));

  const count = Number((await escrow.trade_count()).result);
  const ids: number[] = [];
  for (let id = 1; id <= count; id++) {
    const t = trades.get(id);
    if (!t || !FINAL.has(t.status)) ids.push(id);
  }
  // Batch to stay polite with the public RPC.
  for (let i = 0; i < ids.length; i += 8) {
    await Promise.all(ids.slice(i, i + 8).map((id) => refreshTrade(id).catch((e) => console.warn("trade", id, e.message))));
  }
  lastSync = Date.now();
  events.emit("synced");
}

let inflight: Promise<void> | undefined;
/**
 * Serverless: make sure the cache is at most `maxAgeMs` old before answering.
 * Concurrent callers share one sync. A cold instance waits for the first one;
 * after that we answer from the cache and refresh it (never more than one at a time).
 */
export async function ensureSynced(maxAgeMs = 4000): Promise<void> {
  if (Date.now() - lastSync < maxAgeMs) return;
  inflight ??= sync()
    .catch((e) => console.warn("indexer:", (e as Error).message))
    .finally(() => (inflight = undefined));
  if (!lastSync) await inflight;
}

export function startIndexer(intervalMs = 5000) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await sync();
    } catch (e) {
      console.warn("indexer:", (e as Error).message);
    } finally {
      running = false;
    }
  };
  tick();
  return setInterval(tick, intervalMs);
}

export function initials(name: string) {
  return name
    .split(/\s+/)
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}
