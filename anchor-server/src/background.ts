/**
 * Fire-and-forget work started by a request (e.g. a bot agent locking USDC
 * after a deposit is submitted). A long-running server just lets it run.
 * On serverless the runtime awaits `drain()` after the response, so the
 * instance isn't frozen halfway through a transaction.
 */
const running = new Set<Promise<unknown>>();

export function track<T>(p: Promise<T>): Promise<T> {
  running.add(p);
  p.finally(() => running.delete(p)).catch(() => undefined);
  return p;
}

export async function drain(): Promise<void> {
  while (running.size) await Promise.allSettled([...running]);
}
