"use client";
/**
 * Hosted SEP-24 interactive page. Any Stellar wallet opens this in a popup
 * or webview after calling /sep24/transactions/{deposit,withdraw}/interactive.
 * No wallet connection is needed here: the wallet signs its own payment, and
 * this page only collects the user's choices and confirmations.
 */
import { useParams, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { RatesGate } from "@/components/Rates";
import { DISPUTE_REASONS, USER_REASONS, METHOD_LABEL, quote, REFERENCE_RATES, type AgentView, type MethodKey } from "@openanchor/shared";
import { AgentCard } from "@/components/AgentCard";
import { Icon } from "@/components/Icon";
import { Busy, ErrorBox, Logo, Spinner, TxLink, usePoll } from "@/components/ui";
import { api } from "@/lib/api";
import { local, usdc } from "@/lib/format";

const STATUS_LABEL: Record<string, string> = {
  pending_user_transfer_start: "Waiting for your payment",
  pending_anchor: "Locking in escrow",
  pending_external: "Agent is sending your money",
  pending_user: "Check your account, then confirm",
  pending_stellar: "Settling on Stellar",
  completed: "Complete",
  refunded: "Refunded",
  expired: "Expired",
  error: "Something went wrong",
};

function RampInner() {
  const { id } = useParams<{ id: string }>();
  const t = useSearchParams().get("t") ?? "";
  const { data, error, setData } = usePoll(() => api.ramp(id, t), 3000, [id, t]);
  const raw = data?.raw;

  return (
    <div className="phone-wrap">
      <div className="phone">
        <div className="screen">
          <div className="row">
            <Logo size={32} />
            <div className="col" style={{ gap: 0 }}>
              <span className="b" style={{ fontFamily: "var(--display)", fontSize: 18 }}>OpenAnchor</span>
              <span className="tiny muted">{raw?.kind === "deposit" ? "Cash in" : "Cash out"} · bonded agents · testnet</span>
            </div>
          </div>
          <ErrorBox error={error} />
          {!raw && !error && <div className="center"><Spinner /></div>}
          {raw && raw.status === "incomplete" && <Choose id={id} t={t} raw={raw} onDone={(tx) => setData((d) => (d ? { ...d, raw: { ...d.raw, ...tx } } : d))} />}
          {raw && raw.status !== "incomplete" && <Status id={id} t={t} raw={raw} trade={data?.trade} />}
        </div>
      </div>
    </div>
  );
}

function Choose({ id, t, raw, onDone }: { id: string; t: string; raw: Record<string, string>; onDone: (tx: Record<string, string>) => void }) {
  const withdraw = raw.kind === "withdrawal";
  const [amount, setAmount] = useState(raw.amount ?? "100");
  const [currency, setCurrency] = useState("NGN");
  const [method, setMethod] = useState<MethodKey>("bank");
  const [details, setDetails] = useState("");
  const [agents, setAgents] = useState<AgentView[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const q = Number(amount) > 0 ? quote(withdraw ? "cash_out" : "cash_in", Number(amount).toFixed(7), currency, 60) : null;

  async function find() {
    setError(null);
    setBusy(true);
    try {
      setAgents((await api.rampAgents(id, t, { amount, currency, method })).agents);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function pick(a: AgentView) {
    setBusy(true);
    setError(null);
    try {
      await api.rampSubmit(id, t, { amount, currency, method, agent: a.address, payoutDetails: details });
      onDone({ status: "pending" });
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  if (agents) {
    return (
      <>
        <div className="row between"><span className="section-title">Choose an agent</span><button className="link small" onClick={() => setAgents(null)}>Change amount</button></div>
        <div className="note"><Icon name="shield" size={16} /><span>Only agents whose bond covers {amount} USDC are shown. If one fails to pay, you&apos;re refunded from it.</span></div>
        <ErrorBox error={error} />
        {agents.length === 0 && <div className="card small muted">No agent can cover this right now. Try a smaller amount or another method.</div>}
        {agents.map((a, i) => (
          <div key={a.address} onClick={() => !busy && pick(a)} style={{ cursor: "pointer" }}>
            <AgentCard a={a} best={i === 0} currency={currency} href="#" />
          </div>
        ))}
        {busy && <div className="center"><Spinner /></div>}
      </>
    );
  }

  return (
    <>
      <h1 style={{ fontSize: 28 }}>{withdraw ? "Cash out USDC" : "Cash in to USDC"}</h1>
      <label className="small b">Amount (USDC)</label>
      <input className="input big-num" style={{ fontSize: 28 }} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
      <div className="card yellow row between" style={{ padding: "14px 16px", borderRadius: 20 }}>
        <div className="col"><span className="small b">{withdraw ? "You receive about" : "You pay about"}</span><span className="big-num" style={{ fontSize: 22 }}>{q ? local(q.local, currency) : "—"}</span></div>
        <select value={currency} onChange={(e) => setCurrency(e.target.value)} aria-label="Currency" style={{ background: "var(--ink)", color: "#fff", border: "none", borderRadius: 12, padding: "10px 12px", fontWeight: 600 }}>
          {Object.keys(REFERENCE_RATES).map((c) => <option key={c}>{c}</option>)}
        </select>
      </div>
      <label className="small b">{withdraw ? "Payout method" : "Pay with"}</label>
      <div className="pill-tabs">{(["bank", "mobile_money", "cash"] as MethodKey[]).map((m) => <button key={m} className={`pill ${method === m ? "on" : ""}`} onClick={() => setMethod(m)}>{METHOD_LABEL[m]}</button>)}</div>
      {withdraw && method !== "cash" && (
        <input className="input" placeholder={method === "bank" ? "Bank and account number" : "Mobile money number"} value={details} onChange={(e) => setDetails(e.target.value)} />
      )}
      <ErrorBox error={error} />
      <div className="spacer" />
      <button className="btn" disabled={busy || !(Number(amount) >= 1)} onClick={find}><Busy busy={busy}>Find an agent</Busy></button>
    </>
  );
}

function Status({ id, t, raw, trade }: { id: string; t: string; raw: Record<string, string>; trade?: { status: string; deadline: number } }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [disputing, setDisputing] = useState(false);
  const [reason, setReason] = useState(0);
  const [text, setText] = useState("");
  const withdraw = raw.kind === "withdrawal";
  const final = ["completed", "refunded", "expired", "error"].includes(raw.status);

  const run = (k: string, fn: () => Promise<unknown>) => async () => {
    setBusy(k);
    setError(null);
    try {
      await fn();
      setDisputing(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <div className="card dark col" style={{ gap: 10 }}>
        <span className="row b small" style={{ color: "var(--accent)", gap: 6 }}><Icon name="lock" size={14} color="var(--accent)" /> {STATUS_LABEL[raw.status] ?? raw.status.replace(/_/g, " ")}</span>
        <span className="big-num" style={{ fontSize: 32 }}>{usdc(raw.amount)} USDC</span>
        <span className="small" style={{ color: "#cfcfcf" }}>{withdraw ? "→" : "←"} {local(raw.localAmount, raw.currency)} · {METHOD_LABEL[raw.method as MethodKey]}</span>
      </div>
      <div className="note"><Icon name="info" size={16} /><span>{raw.message}</span></div>

      {withdraw && raw.status === "pending_user_transfer_start" && (
        <div className="card" style={{ padding: "4px 16px" }}>
          <div className="kv"><span className="k">Your wallet sends</span><span className="v">{raw.amount} USDC</span></div>
          <div className="kv"><span className="k">To</span><span className="v">OpenAnchor anchor account</span></div>
          <div className="kv"><span className="k">Memo</span><span className="v mono">{raw.memo}</span></div>
          <div className="small muted" style={{ padding: "8px 0 12px" }}>Return to your wallet to approve the payment. It goes straight into Soroban escrow, backed by the agent&apos;s bond.</div>
        </div>
      )}

      {(raw.tradeId || raw.stellarTxId) && <div className="card" style={{ padding: "4px 16px" }}>
        {raw.tradeId && <div className="kv"><span className="k">Escrow trade</span><span className="v">#{raw.tradeId} · {trade?.status}</span></div>}
        {raw.stellarTxId && <div className="kv"><span className="k">{withdraw ? "Your payment" : "Release"}</span><span className="v"><TxLink hash={raw.stellarTxId} /></span></div>}
        {raw.openTxHash && <div className="kv"><span className="k">Escrow lock</span><span className="v"><TxLink hash={raw.openTxHash} /></span></div>}
        {raw.releaseTxHash && <div className="kv"><span className="k">Release</span><span className="v"><TxLink hash={raw.releaseTxHash} /></span></div>}
        {raw.refundTxHash && <div className="kv"><span className="k">Refund</span><span className="v"><TxLink hash={raw.refundTxHash} /></span></div>}
      </div>}

      <ErrorBox error={error} />
      <div className="spacer" />
      {disputing ? (
        <div className="col" style={{ gap: 8 }}>
          {USER_REASONS.map((i) => <button key={i} className={`radio ${reason === i ? "on" : ""}`} onClick={() => setReason(i)}><i />{DISPUTE_REASONS[i]}</button>)}
          <textarea className="input" placeholder="What happened?" value={text} onChange={(e) => setText(e.target.value)} />
          <button className="btn danger" disabled={!!busy} onClick={run("dispute", () => api.rampDispute(id, t, reason, text))}><Busy busy={busy === "dispute"}>Submit dispute</Busy></button>
        </div>
      ) : (
        <>
          {withdraw && ["pending_user", "pending_external"].includes(raw.status) && (
            <button className="btn" disabled={!!busy} onClick={run("confirm", () => api.rampConfirm(id, t))}><Busy busy={busy === "confirm"}>I&apos;ve received the money</Busy></button>
          )}
          {!withdraw && raw.status === "pending_user_transfer_start" && (
            <button className="btn" disabled={!!busy} onClick={run("paid", () => api.rampPaid(id, t))}><Busy busy={busy === "paid"}>I&apos;ve handed over the cash</Busy></button>
          )}
          {withdraw && raw.tradeId && !final && trade?.status !== "disputed" && (
            <button className="link danger" onClick={() => setDisputing(true)}>Something&apos;s wrong · open a dispute</button>
          )}
          {final && <div className="center small muted">You can close this window and return to your wallet.</div>}
        </>
      )}
    </>
  );
}

export default function Ramp() {
  return <Suspense><RatesGate><RampInner /></RatesGate></Suspense>;
}
