"use client";
import { useState } from "react";
import { DISPUTE_REASONS, explainError } from "@openanchor/shared";
import { Busy, ErrorBox, Spinner, TopBar, TxLink, usePoll } from "@/components/ui";
import { api } from "@/lib/api";
import { short, usdc } from "@/lib/format";

/**
 * Testnet arbiter console. On testnet a single arbiter key rules disputes;
 * the hosted demo keeps it server-side behind a token (shown in the README)
 * so judges can play the arbiter. Roadmap: bonded community arbiters.
 */
export default function Arbiter() {
  const { data } = usePoll(() => api.disputes(), 5000, []);
  const [token, setToken] = useState(() => (typeof window !== "undefined" ? localStorage.getItem("oa.arbiter") ?? "" : ""));
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [last, setLast] = useState<{ id: number; hash: string; slashed: string } | null>(null);

  async function rule(id: number, userWins: boolean) {
    setBusy(`${id}${userWins}`);
    setError(null);
    try {
      localStorage.setItem("oa.arbiter", token);
      const r = await api.rule(id, userWins, token);
      setLast({ id, ...r });
    } catch (e) {
      setError(explainError(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="phone">
      <div className="screen">
        <TopBar back="/app/home" title="Arbiter console" sub="Testnet arbiter key" />
        <input className="input" placeholder="Arbiter token" value={token} onChange={(e) => setToken(e.target.value)} />
        <div className="note small">Rule: no proof of payment by the deadline means the user wins. A user win refunds the escrow and slashes the trade amount from the agent&apos;s bond to the user.</div>
        <ErrorBox error={error} />
        {last && <div className="note">Trade #{last.id} ruled · slashed {usdc(Number(last.slashed) / 1e7)} USDC · <TxLink hash={last.hash} /></div>}
        {!data && <div className="center"><Spinner /></div>}
        {data?.disputes.length === 0 && <div className="small muted">No disputes yet.</div>}
        {data?.disputes.map((d) => (
          <div key={d.tradeId} className="card col" style={{ gap: 10 }}>
            <div className="row between">
              <span className="b">Trade #{d.tradeId} · {usdc(d.amount)} USDC</span>
              <span className={`chip ${d.ruling === "pending" ? "" : d.ruling === "user_wins" ? "ok" : "white"}`}>{d.ruling.replace("_", " ")}</span>
            </div>
            <span className="small muted">Agent {d.trade?.agentName} ({short(d.agent)}) · user {short(d.user)} · {DISPUTE_REASONS[d.reason]}</span>
            <span className="small">Receipt hash from agent: {d.trade?.receiptHash ? <span className="mono tiny">{d.trade.receiptHash.slice(0, 20)}…</span> : <b>none (never marked paid)</b>}</span>
            {d.files.map((f) => (
              <div key={f.hash} className="small" style={{ background: "var(--soft)", borderRadius: 12, padding: 10 }}>
                <b>{f.party === d.agent ? "Agent" : "User"}:</b> {f.text}
                {f.fileDataUrl?.startsWith("data:image") && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={f.fileDataUrl} alt={f.fileName ?? "evidence"} style={{ display: "block", maxWidth: "100%", marginTop: 8, borderRadius: 8 }} />
                )}
                <div className="tiny muted mono">sha256 {f.hash.slice(0, 24)}… (on-chain)</div>
              </div>
            ))}
            {d.ruling === "pending" ? (
              <div className="grid2">
                <button className="btn small" style={{ width: "100%" }} disabled={!!busy || !token} onClick={() => rule(d.tradeId, true)}><Busy busy={busy === `${d.tradeId}true`}>User wins</Busy></button>
                <button className="btn small secondary" style={{ width: "100%" }} disabled={!!busy || !token} onClick={() => rule(d.tradeId, false)}><Busy busy={busy === `${d.tradeId}false`}>Agent wins</Busy></button>
              </div>
            ) : (
              <span className="small">Slashed {usdc(d.slashed)} USDC{d.trade?.meta.txs?.ruling && <> · ruling <TxLink hash={d.trade.meta.txs.ruling} /></>}</span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
