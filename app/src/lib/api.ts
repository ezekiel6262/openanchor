import type { AgentView, Deployment, DisputeView, Signer, TradeView } from "@openanchor/shared";

export interface TradeMeta {
  currency?: string;
  localAmount?: string;
  fee?: string;
  payoutDetails?: string;
  sep24Id?: string;
  txs?: Record<string, string>;
}

export type TradeJson = TradeView & {
  meta: TradeMeta;
  agentName?: string;
  agentCashPoint?: import("@openanchor/shared").CashPoint;
  agentInitials?: string;
  agentBond?: string;
  dispute?: DisputeView;
};

async function call<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const res = await fetch(path, {
    ...init,
    method: init?.method ?? (init?.json !== undefined ? "POST" : "GET"),
    headers: { ...(init?.json !== undefined ? { "Content-Type": "application/json" } : {}), ...init?.headers },
    body: init?.json !== undefined ? JSON.stringify(init.json) : init?.body,
    cache: "no-store",
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `${res.status} ${res.statusText}`);
  return body as T;
}

/**
 * A SEP-10 token for the wallet's account: the anchor sends a challenge
 * transaction, the wallet signs it (it is never submitted), and the anchor
 * answers with a JWT. Cached for the session.
 */
export async function anchorToken(w: { publicKey: string; signer: Signer }): Promise<string> {
  const key = `oa.sep10.${w.publicKey}`;
  const hit = sessionStorage.getItem(key);
  if (hit) {
    try {
      if (JSON.parse(atob(hit.split(".")[1])).exp * 1000 > Date.now() + 60_000) return hit;
    } catch {
      /* fetch a new one */
    }
  }
  if (!w.signer.signTransaction) throw new Error("This wallet can't sign in to the anchor.");
  const c = await call<{ transaction: string; network_passphrase: string }>(`/auth?account=${w.publicKey}`);
  const { signedTxXdr } = await w.signer.signTransaction(c.transaction, { networkPassphrase: c.network_passphrase, address: w.publicKey });
  const r = await call<{ token: string }>("/auth", { json: { transaction: signedTxXdr } });
  sessionStorage.setItem(key, r.token);
  return r.token;
}

export interface ChargeJson {
  id: string;
  merchant: string;
  merchantName: string;
  local: string;
  currency: string;
  amount: string;
  rate: number;
  note?: string;
  memo: string;
  uri: string;
  createdAt: number;
  expiresAt: number;
  status: "pending" | "paid";
  paidTx?: string;
  payer?: string;
  paidAt?: number;
}

export const api = {
  config: () => call<{ deployment: Deployment; homeDomain: string; publicUrl: string; lastSync: number }>("/api/config"),
  stats: () =>
    call<{ agents: number; totalBond: number; trades: number; completed: number; refunded: number; disputes: number; volume: number; corridors: Record<string, { agents: number; bond: number; online: number }> }>("/api/stats"),
  agents: (q: { amount?: string; method?: string; currency?: string; sort?: string; exclude?: string }) =>
    call<{ agents: AgentView[] }>(`/api/agents?${new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][])}`),
  allAgents: () => call<{ agents: AgentView[] }>("/api/agents?all=1"),
  agent: (address: string) => call<{ agent: AgentView; ratings: { stars: number }[] }>(`/api/agents/${address}`),
  createCharge: (token: string, body: { local: number; currency: string; note?: string; name?: string }) =>
    call<{ charge: ChargeJson }>("/api/charges", { json: body, headers: { Authorization: `Bearer ${token}` } }),
  charge: (id: string) => call<{ charge: ChargeJson }>(`/api/charges/${id}`),
  sales: (merchant: string) => call<{ charges: ChargeJson[] }>(`/api/charges?merchant=${merchant}`),
  purchases: (payer: string) => call<{ charges: ChargeJson[] }>(`/api/charges?payer=${payer}`),
  chargeByMemo: (memo: string) => call<{ charge: ChargeJson }>(`/api/charges/memo/${encodeURIComponent(memo)}`),
  setCashPoint: (address: string, token: string, cp: { place: string; area: string; hours: string }) =>
    call<{ agent: AgentView }>(`/api/agents/${address}/cashpoint`, { method: "PUT", json: cp, headers: { Authorization: `Bearer ${token}` } }),
  refreshAgent: (address: string) => call<{ agent: AgentView }>(`/api/agents/${address}/refresh`, { method: "POST" }),
  requests: (address: string) =>
    call<{ requests: { id: string; amount: string; currency: string; localAmount: string; method: string; account: string; startedAt: string }[] }>(`/api/agents/${address}/requests`),
  linkRequest: (id: string, tradeId: number) => call(`/api/requests/${id}/link`, { json: { tradeId } }),
  trades: (q: { user?: string; agent?: string }) =>
    call<{ trades: TradeJson[] }>(`/api/trades?${new URLSearchParams(q as Record<string, string>)}`),
  trade: (id: number | string, fresh = false) => call<{ trade: TradeJson }>(`/api/trades/${id}${fresh ? "?fresh=1" : ""}`),
  refreshTrade: (id: number, label?: string, hash?: string) => call<{ trade: TradeJson }>(`/api/trades/${id}/refresh`, { json: { label, hash } }),
  tradeMeta: (id: number, meta: TradeMeta) => call(`/api/trades/${id}/meta`, { json: meta }),
  handshake: (tradeId: number, authXdr: string[], validUntilLedger: number) =>
    call<{ code: string; expiresAt: string }>("/api/handshake", { json: { tradeId, authXdr, validUntilLedger } }),
  handshakeInfo: (code: string) => call<{ tradeId: number; amount: string; status: string; redeemedTx?: string }>(`/api/handshake/${code}`),
  redeem: (code: string) => call<{ hash: string; tradeId: number }>(`/api/handshake/${code}/redeem`, { method: "POST" }),
  evidence: (e: { tradeId: number; party: string; text?: string; fileName?: string; fileDataUrl?: string }) => call<{ hash: string }>("/api/evidence", { json: e }),
  disputes: () => call<{ disputes: (DisputeView & { trade?: TradeJson; files: { hash: string; text?: string; fileName?: string; fileDataUrl?: string; party: string }[] })[] }>("/api/disputes"),
  rule: (tradeId: number, userWins: boolean, token: string) => call<{ hash: string; slashed: string }>("/api/arbiter/rule", { json: { tradeId, userWins, token } }),
  rate: (tradeId: number, stars: number, by: string) => call("/api/ratings", { json: { tradeId, stars, by } }),
  rates: () => call<{ rates: Record<string, number>; asOf?: string; source?: string }>("/api/rates"),
  cashIn: (b: { account: string; amount: string; currency: string; method: string; agent: string }) =>
    call<{ id: string; t: string }>("/api/cash-in", { json: b }),
  ramp: (id: string, t: string) => call<{ transaction: Record<string, unknown>; raw: Record<string, string>; trade?: TradeView }>(`/sep24/interactive/${id}?t=${t}`),
  rampAgents: (id: string, t: string, q: Record<string, string>) => call<{ agents: AgentView[] }>(`/sep24/interactive/${id}/agents?t=${t}&${new URLSearchParams(q)}`),
  rampSubmit: (id: string, t: string, b: Record<string, string>) => call<{ transaction: Record<string, unknown> }>(`/sep24/interactive/${id}/submit?t=${t}`, { json: b }),
  rampConfirm: (id: string, t: string) => call<{ hash: string }>(`/sep24/interactive/${id}/confirm?t=${t}`, { method: "POST" }),
  rampPaid: (id: string, t: string) => call(`/sep24/interactive/${id}/paid?t=${t}`, { method: "POST" }),
  rampDispute: (id: string, t: string, reason: number, text: string) => call<{ hash: string }>(`/sep24/interactive/${id}/dispute?t=${t}`, { json: { reason, text } }),
};
