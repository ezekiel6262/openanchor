import type { Keypair } from "@stellar/stellar-sdk";
import { rpc } from "@stellar/stellar-sdk";
import { clients, keypairSigner, send, TESTNET, type Clients } from "@openanchor/shared";
import { config } from "./config.ts";

export const rpcServer = new rpc.Server(TESTNET.rpcUrl);

const cache = new Map<string, Promise<Clients>>();

/** Contract clients that source and sign transactions as `kp`. */
export function as(kp: Keypair): Promise<Clients> {
  const k = kp.publicKey();
  if (!cache.has(k)) {
    cache.set(k, clients({ deployment: config.deployment, publicKey: k, signer: keypairSigner(kp) }));
  }
  return cache.get(k)!;
}

/** Read-only clients (simulations sourced from the anchor account). */
export const reader = () => as(config.anchor);

/**
 * Serialise submissions per source account so concurrent requests don't
 * collide on sequence numbers.
 */
const queues = new Map<string, Promise<unknown>>();
export function submitAs<T>(kp: Keypair, fn: (c: Clients) => Promise<T>): Promise<T> {
  const k = kp.publicKey();
  const prev = queues.get(k) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(async () => fn(await as(kp)));
  queues.set(k, next);
  return next;
}

export { send };
