/**
 * The anchor's background work, as steps a host can run when it chooses.
 *
 * A long-running server (server.ts) runs them on timers. On Vercel there is
 * no process between requests, so the route handler runs `beforeRequest`
 * first, flushes the store before answering, and runs `backgroundTick` after
 * the response (plus a daily cron as a backstop). Wallets and the web app
 * poll while a trade is in flight, so bots and deposit payouts still react
 * within a few seconds while someone is watching.
 */
import { tick as botTick } from "./bot.ts";
import { drain } from "./background.ts";
import { ensureSynced, sync } from "./indexer.ts";
import { sep24Tick } from "./sep24.ts";
import { syncStore } from "./store.ts";

/** Load fresh-enough state before a request is handled. */
export async function beforeRequest(): Promise<void> {
  await syncStore(3000);
  await ensureSynced();
}

/** Write any pending changes. Await before the response goes out. */
export function flush(): Promise<void> {
  return syncStore(Infinity);
}

let lastTick = 0;
let ticking: Promise<void> | undefined;

/**
 * Index the chain, let bot agents act, watch SEP-24 payments and pay out
 * deposits, then wait for everything started and save. Throttled per
 * instance; `force` skips the throttle (the cron).
 */
export function backgroundTick(force = false, minGapMs = 3000): Promise<void> {
  if (ticking) return ticking;
  if (!force && Date.now() - lastTick < minGapMs) return Promise.resolve();
  lastTick = Date.now();
  ticking = (async () => {
    try {
      await syncStore(force ? 0 : 3000);
      await sync().catch((e) => console.warn("indexer:", (e as Error).message));
      await botTick().catch((e) => console.warn("bot:", (e as Error).message));
      await sep24Tick().catch((e) => console.warn("sep24:", (e as Error).message));
      await drain();
    } finally {
      await flush().catch((e) => console.warn("store:", (e as Error).message));
      ticking = undefined;
    }
  })();
  return ticking;
}
