/**
 * Keeper: after a trade's payment deadline, `refund_after_deadline` can be
 * called by anyone. The keeper calls it from the anchor account so users get
 * their USDC back without lifting a finger.
 */
import { send, submitAs } from "./chain.ts";
import { config } from "./config.ts";
import { events, refreshAgent, refreshTrade, trades } from "./indexer.ts";
import { recordTradeTx } from "./store.ts";

const inFlight = new Set<number>();

/** One keeper pass. Resolves when every refund it started has finished. */
export async function tick() {
  const now = Date.now() / 1000;
  const work: Promise<void>[] = [];
  for (const t of trades.values()) {
    if ((t.status !== "open" && t.status !== "accepted") || now <= t.deadline + 5 || inFlight.has(t.id)) continue;
    inFlight.add(t.id);
    work.push(
      submitAs(config.anchor, async (c) => send(await c.escrow.refund_after_deadline({ id: BigInt(t.id) })))
        .then(async ({ hash }) => {
          recordTradeTx(t.id, "refund", hash);
          console.log(`[keeper] trade ${t.id} refund ${hash}`);
          await refreshTrade(t.id);
          await refreshAgent(t.agent);
        })
        .catch((e) => {
          // Another instance may have refunded it already; the next pass sees the new status.
          console.warn(`[keeper] trade ${t.id} refund failed: ${(e as Error).message.slice(0, 160)}`);
          inFlight.delete(t.id);
        }),
    );
  }
  await Promise.all(work);
}

export function startKeeper(intervalMs = 5000) {
  events.on("synced", () => tick().catch((e) => console.warn("keeper:", e.message)));
  return setInterval(() => tick().catch(() => undefined), intervalMs);
}
