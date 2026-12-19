import type { AgentView, Deployment, DisputeView, TradeView } from "@openanchor/shared";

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

export const api = {
  config: () => call<{ deployment: Deployment; homeDomain: string; publicUrl: string; lastSync: number }>("/api/config"),
  stats: () =>
    call<{ agents: number; totalBond: number; trades: number; completed: number; refunded: number; disputes: number; volume: number; corridors: Record<string, { agents: number; bond: number; online: number }> }>("/api/stats"),
  agents: (q: { amount?: string; method?: string; currency?: string; sort?: string; exclude?: string }) =>
    call<{ agents: AgentView[] }>(`/api/agents?${new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][])}`),
  allAgents: () => call<{ agents: AgentView[] }>("/api/agents?all=1"),
  agent: (address: string) => call<{ agent: AgentView; ratings: { stars: number }[] }>(`/api/agents/${address}`),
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
  faucet: (address: string) => call<{ hash: string; amount: string }>("/api/faucet", { json: { address } }),
  cashIn: (b: { account: string; amount: string; currency: string; method: string; agent: string }) =>
    call<{ id: string; t: string }>("/api/cash-in", { json: b }),
  ramp: (id: string, t: string) => call<{ transaction: Record<string, unknown>; raw: Record<string, string>; trade?: TradeView }>(`/sep24/interactive/${id}?t=${t}`),
  rampAgents: (id: string, t: string, q: Record<string, string>) => call<{ agents: AgentView[] }>(`/sep24/interactive/${id}/agents?t=${t}&${new URLSearchParams(q)}`),
  rampSubmit: (id: string, t: string, b: Record<string, string>) => call<{ transaction: Record<string, unknown> }>(`/sep24/interactive/${id}/submit?t=${t}`, { json: b }),
  rampConfirm: (id: string, t: string) => call<{ hash: string }>(`/sep24/interactive/${id}/confirm?t=${t}`, { method: "POST" }),
  rampPaid: (id: string, t: string) => call(`/sep24/interactive/${id}/paid?t=${t}`, { method: "POST" }),
  rampDispute: (id: string, t: string, reason: number, text: string) => call<{ hash: string }>(`/sep24/interactive/${id}/dispute?t=${t}`, { json: { reason, text } }),
};
