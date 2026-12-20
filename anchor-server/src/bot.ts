/**
 * Two background jobs.
 *
 * Keeper: after a trade's deadline, `refund_after_deadline` can be called by
 * anyone. The keeper calls it so users get refunds without lifting a finger.
 *
 * Agent bot (testnet demo only): drives the seeded agents so a judge can run
 * the user flow alone. "honest" agents accept and mark the payment sent;
 * "never_pays" accepts and then goes silent, for the dispute demo. Agents
 * that sign up through the app are never driven by the bot.
 */
import type { Keypair } from "@stellar/stellar-sdk";
import { sha256, type TradeView } from "@openanchor/shared";
import { config } from "./config.ts";
import { send, submitAs } from "./chain.ts";
import { agents, events, refreshAgent, refreshTrade, trades } from "./indexer.ts";
import { recordTradeTx } from "./store.ts";

const inFlight = new Set<string>();
const firstSeen = new Map<string, number>();

async function act(t: TradeView, action: string, kp: Keypair, fn: () => Promise<{ hash: string }>) {
  const k = `${t.id}:${action}`;
  if (inFlight.has(k)) return;
  // Another instance may already have done it (serverless): skip if the chain moved on.
  if (trades.get(t.id)?.status !== t.status) return;
  inFlight.add(k);
  try {
    const { hash } = await fn();
    recordTradeTx(t.id, action, hash);
    console.log(`[${kp === config.anchor ? "keeper" : "bot"}] trade ${t.id} ${action} ${hash}`);
    await refreshTrade(t.id);
    await refreshAgent(t.agent);
  } catch (e) {
    console.warn(`[bot] trade ${t.id} ${action} failed: ${(e as Error).message.slice(0, 160)}`);
    inFlight.delete(k); // allow retry
  }
}

/** True once a trade has sat in its current status for the bot delay. */
function ripe(t: TradeView): boolean {
  const k = `${t.id}:${t.status}`;
  if (!firstSeen.has(k)) firstSeen.set(k, Date.now());
  return Date.now() - firstSeen.get(k)! >= config.botDelayMs;
}

/** One pass of the keeper and the demo agents. Resolves when every action it started has finished. */
export async function tick() {
  const work: Promise<void>[] = [];
  const act_ = (...a: Parameters<typeof act>) => work.push(act(...a));
  const now = Date.now() / 1000;
  const botKeys = config.botKeys();
  for (const t of trades.values()) {
    // Keeper: refund anything past its deadline that nobody marked as paid.
    if ((t.status === "open" || t.status === "accepted") && now > t.deadline + 5) {
      act_(t, "refund", config.anchor, () =>
        submitAs(config.anchor, async (c) => send(await c.escrow.refund_after_deadline({ id: BigInt(t.id) }))),
      );
      continue;
    }
    if (!config.botEnabled) continue;
    const kp = botKeys[t.agent];
    const mode = agents.get(t.agent)?.profile?.bot;
    if (!kp || !mode || mode === "manual") continue;
    if (!ripe(t)) continue;

    if (t.kind === "cash_out" && t.status === "open") {
      act_(t, "accept", kp, () => submitAs(kp, async (c) => send(await c.escrow.accept({ id: BigInt(t.id) }))));
    } else if (t.kind === "cash_out" && t.status === "accepted" && mode === "honest") {
      // Simulated fiat leg: the agent commits to a hash of its transfer reference.
      const ref = `OA-${t.method.toUpperCase()}-${t.id}-${Date.now()}`;
      act_(t, "mark_sent", kp, () =>
        submitAs(kp, async (c) => send(await c.escrow.mark_sent({ id: BigInt(t.id), receipt_hash: sha256(ref) }))),
      );
    } else if (t.kind === "cash_in" && t.status === "paid" && mode === "honest") {
      // User says they handed over the cash; the honest agent counts it and releases.
      act_(t, "release", kp, () => submitAs(kp, async (c) => send(await c.escrow.release({ id: BigInt(t.id) }))));
    }
  }
  await Promise.all(work);
}

export function startBot(intervalMs = 3000) {
  events.on("synced", () => tick().catch((e) => console.warn("bot:", e.message)));
  return setInterval(() => tick().catch(() => undefined), intervalMs);
}
