"use client";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { METHOD_LABEL } from "@openanchor/shared";
import { Icon } from "@/components/Icon";
import { Spinner, TopBar, TxLink, usePoll } from "@/components/ui";
import { api } from "@/lib/api";
import { local, short, usdc, shortName } from "@/lib/format";
import { useWallet } from "@/lib/useWallet";

export default function Receipt() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { wallet } = useWallet();
  const { data } = usePoll(() => api.trade(id), 5000, [id]);
  const [stars, setStars] = useState(0);
  const t = data?.trade;
  if (!t) return <div className="phone"><div className="screen"><TopBar back="/app/home" /><div className="center"><Spinner /></div></div></div>;
  const out = t.kind === "cash_out";
  const name = shortName(t.agentName, "the agent");
  const dur = t.closedAt && t.openedAt ? t.closedAt - t.openedAt : 0;
  const releaseTx = t.meta.txs?.release;

  async function rate(n: number) {
    setStars(n);
    if (wallet) await api.rate(t!.id, n, wallet.publicKey).catch(() => undefined);
  }

  return (
    <div className="phone">
      <div className="screen">
        <TopBar action={<button className="icon-btn" aria-label="Close" onClick={() => router.push("/app/home")}><Icon name="close" /></button>} />
        <div className="col center" style={{ alignItems: "center", gap: 10 }}>
          <div style={{ width: 84, height: 84, borderRadius: "50%", background: "var(--accent)", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <Icon name="check" size={40} strokeWidth={3} />
          </div>
          <h1 style={{ fontSize: 30 }}>{t.status === "released" ? "Trade complete" : "Trade closed"}</h1>
          <p className="muted" style={{ margin: 0, fontSize: 14, lineHeight: 1.5 }}>
            {out
              ? `You received ${local(t.meta.localAmount, t.meta.currency)} and ${usdc(t.amount)} USDC was released to ${t.agentName?.replace(/\.$/, "")}.`
              : `You paid ${local(t.meta.localAmount, t.meta.currency)} and ${usdc(t.amount)} USDC was released to your wallet.`}
          </p>
        </div>
        <div className="card" style={{ padding: "4px 16px" }}>
          <div className="kv"><span className="k">{out ? "Sent" : "Received"}</span><span className="v">{usdc(t.amount)} USDC</span></div>
          <div className="kv"><span className="k">{out ? "Received" : "Paid"}</span><span className="v">{local(t.meta.localAmount, t.meta.currency)}</span></div>
          <div className="kv"><span className="k">Agent fee</span><span className="v">{(t.rateBps / 100).toFixed(1)}% · {usdc(t.meta.fee)} USDC</span></div>
          <div className="kv"><span className="k">Network fee</span><span className="v">&lt; 0.01 XLM</span></div>
          <div className="kv"><span className="k">Method</span><span className="v">{METHOD_LABEL[t.method]}</span></div>
          {dur > 0 && <div className="kv"><span className="k">Time</span><span className="v">{Math.floor(dur / 60)} min {dur % 60} s</span></div>}
        </div>
        <a className="card row between" href={releaseTx ? `https://stellar.expert/explorer/testnet/tx/${releaseTx}` : undefined} target="_blank" rel="noreferrer" style={{ background: "var(--soft)", border: "none" }}>
          <div className="col"><span className="small muted">Release transaction</span><span className="b mono">{releaseTx ? short(releaseTx, 4) : "—"}</span></div>
          <span className="row small b" style={{ gap: 4 }}>View on explorer <Icon name="external" size={14} /></span>
        </a>
        <div className="small muted center">Escrow lock <TxLink hash={t.meta.txs?.open} /> · trade #{t.id} in contract</div>
        <div className="col center" style={{ gap: 10 }}>
          <span className="b">Rate {name}</span>
          <div className="stars">
            {[1, 2, 3, 4, 5].map((n) => (
              <button key={n} aria-label={`${n} stars`} onClick={() => rate(n)}>
                <Icon name="star" size={30} color="var(--ink)" fill={n <= stars ? "var(--accent)" : "#fff"} strokeWidth={1.6} />
              </button>
            ))}
          </div>
        </div>
        <div className="spacer" />
        <button className="btn" onClick={() => router.push("/app/home")}>Back to home</button>
      </div>
    </div>
  );
}
