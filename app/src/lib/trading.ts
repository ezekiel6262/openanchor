"use client";
import { METHOD, quote, send, sha256, signRelease, toUnits, type Clients, type MethodKey } from "@openanchor/shared";
import { api } from "./api";
import type { ActiveWallet } from "./wallet";
import type { Deployment } from "@openanchor/shared";

/** Payment window for app trades: the agent must pay within this. */
export const WINDOW_SECS = 15 * 60;

/** Cash out: lock the user's USDC in escrow with the chosen agent. Signed by the user. */
export async function openCashOut(c: Clients, w: ActiveWallet, o: { agent: string; amount: string; currency: string; method: MethodKey; rateBps: number }) {
  const q = quote("cash_out", Number(o.amount).toFixed(7), o.currency, o.rateBps);
  const quoteHash = sha256(JSON.stringify({ ...q, agent: o.agent, at: Date.now() }));
  const r = await send<bigint>(
    await c.escrow.open_trade({
      kind: 0,
      funder: w.publicKey,
      user: w.publicKey,
      agent: o.agent,
      amount: toUnits(Number(o.amount).toFixed(7)),
      method: METHOD[o.method],
      rate_bps: o.rateBps,
      quote_hash: quoteHash,
      window_secs: BigInt(WINDOW_SECS),
    }),
  );
  const id = Number(r.result);
  await api.tradeMeta(id, { currency: o.currency, localAmount: q.local, fee: q.fee });
  await api.refreshTrade(id, "open", r.hash);
  return id;
}

/** Ramp tokens for app cash-ins, so the trade screen can say "I've paid". */
export function saveRamp(tradeId: number, r: { id: string; t: string }) {
  const all = JSON.parse(localStorage.getItem("oa.ramps") ?? "{}");
  all[tradeId] = r;
  localStorage.setItem("oa.ramps", JSON.stringify(all));
}
export function rampFor(tradeId: number): { id: string; t: string } | undefined {
  return JSON.parse(localStorage.getItem("oa.ramps") ?? "{}")[tradeId];
}

/** Cash in: ask the agent to lock USDC for us; resolves with the trade id once locked. */
export async function requestCashIn(w: ActiveWallet, o: { agent: string; amount: string; currency: string; method: MethodKey }, onWait?: (msg: string) => void) {
  const r = await api.cashIn({ account: w.publicKey, ...o });
  for (let i = 0; i < 60; i++) {
    const s = await api.ramp(r.id, r.t);
    const tradeId = Number(s.raw.tradeId);
    if (tradeId) {
      saveRamp(tradeId, r);
      return tradeId;
    }
    if (s.raw.status === "error") throw new Error(String(s.raw.message));
    onWait?.(String(s.raw.message ?? "Waiting for the agent…"));
    await new Promise((res) => setTimeout(res, 2000));
  }
  throw new Error("The agent didn't respond. Try another agent.");
}

/** QR handshake: sign the release on this device and get a short code for it. */
export async function makeReleaseCode(d: Deployment, w: ActiveWallet, tradeId: number) {
  const funder = w.keypair ?? { publicKey: w.publicKey, signAuthEntry: w.signer.signAuthEntry! };
  // Simulate as the anchor account; it's the one that relays when the code is scanned.
  const signed = await signRelease({ deployment: d, tradeId, funder, simulateAs: d.accounts.anchor, validForLedgers: 60 });
  return api.handshake(tradeId, signed.authXdr, signed.validUntilLedger);
}
