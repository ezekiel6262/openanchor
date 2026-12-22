"use client";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { DISPUTE_REASONS, METHOD_LABEL } from "@openanchor/shared";
import { Icon } from "@/components/Icon";
import { Busy, ErrorBox, Spinner, TopBar, TxLink, useCountdown, usePoll } from "@/components/ui";
import { api, type TradeJson } from "@/lib/api";
import { clock, local, tradeRef, usdc } from "@/lib/format";
import { rampFor, WINDOW_SECS } from "@/lib/trading";
import { useWallet } from "@/lib/useWallet";

export default function Trade() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { wallet } = useWallet();
  const { data, error } = usePoll(() => api.trade(id), 3000, [id]);
  const t = data?.trade;
  const left = useCountdown(t?.deadline);

  useEffect(() => {
    // The funder lands on the receipt once released; the agent stays here.
    if (t?.status === "released" && wallet && t.agent !== wallet.publicKey) router.replace(`/app/trade/${id}/receipt`);
  }, [t?.status, t?.agent, wallet, id, router]);

  if (!t) return <div className="phone"><div className="screen"><TopBar back="/app/home" title="Trade" /><ErrorBox error={error} />{!error && <div className="center"><Spinner /></div>}</div></div>;
  const isAgent = wallet?.publicKey === t.agent;
  const pct = Math.min(100, (left / WINDOW_SECS) * 100);

  return (
    <div className="phone">
      <div className="screen">
        <TopBar back="/app/home" title={`Trade ${tradeRef(t.id)}`} action={<span className="icon-btn" aria-label="Chat with agent"><Icon name="chat" /></span>} />
        <Header t={t} left={left} pct={pct} />
        {t.kind === "cash_out" ? <CashOutSteps t={t} /> : <CashInSteps t={t} />}
        <div className="card" style={{ padding: "4px 16px" }}>
          <div className="kv"><span className="k">Agent</span><span className="v">{t.agentName} · bond {usdc(t.agentBond, 0)} USDC</span></div>
          {t.agentCashPoint && <div className="kv"><span className="k">Meet at</span><span className="v">{t.agentCashPoint.place}<br /><span className="small muted">{t.agentCashPoint.area}{t.agentCashPoint.hours ? ` · ${t.agentCashPoint.hours}` : ""}</span></span></div>}
          <div className="kv"><span className="k">{t.kind === "cash_out" ? "You receive" : "You pay"}</span><span className="v">{local(t.meta.localAmount, t.meta.currency)}<br /><span className="small muted">by {METHOD_LABEL[t.method].toLowerCase()}</span></span></div>
          <div className="kv"><span className="k">Escrow tx</span><span className="v"><TxLink hash={t.meta.txs?.open} /></span></div>
          {t.receiptHash && <div className="kv"><span className="k">Payment proof hash</span><span className="v mono tiny">{t.receiptHash.slice(0, 16)}…</span></div>}
          {t.meta.txs?.refund && <div className="kv"><span className="k">Refund tx</span><span className="v"><TxLink hash={t.meta.txs.refund} /></span></div>}
          {t.meta.txs?.dispute && <div className="kv"><span className="k">Dispute tx</span><span className="v"><TxLink hash={t.meta.txs.dispute} /></span></div>}
          {t.meta.txs?.ruling && <div className="kv"><span className="k">Ruling tx</span><span className="v"><TxLink hash={t.meta.txs.ruling} /></span></div>}
        </div>
        <div className="spacer" />
        {isAgent ? <AgentHint t={t} /> : <Actions t={t} />}
      </div>
    </div>
  );
}

function Header({ t, left, pct }: { t: TradeJson; left: number; pct: number }) {
  const titles: Record<string, string> = {
    open: "Locked in escrow", accepted: "Locked in escrow", paid: "Agent says it's paid", released: "Released",
    refunded: "Refunded to you", disputed: "Frozen: dispute open", resolved: t.dispute?.ruling === "user_wins" ? "Dispute won" : "Dispute ruled",
  };
  const live = ["open", "accepted"].includes(t.status);
  return (
    <div className="card dark col" style={{ gap: 14, padding: 20 }}>
      <div className="row between small">
        <span className="row b" style={{ color: "var(--accent)", gap: 6 }}><Icon name="lock" size={14} /> {titles[t.status]}</span>
        {live && <span style={{ color: "#bdbdbd" }}>{t.kind === "cash_out" ? "Agent pays within" : "Pay within"}</span>}
      </div>
      <div className="row between" style={{ alignItems: "baseline" }}>
        <span className="big-num" style={{ fontSize: 38 }}>{usdc(t.amount)} USDC</span>
        {live && <span className="big-num" style={{ fontSize: 30, color: "var(--accent)" }}>{clock(left)}</span>}
      </div>
      {live && <div className="progress"><i style={{ width: `${pct}%` }} /></div>}
      <span className="small" style={{ color: "#cfcfcf" }}>
        {t.status === "refunded"
          ? "The agent didn't pay in time, so the escrow returned your USDC automatically."
          : t.status === "disputed"
            ? "Nobody can move this USDC until the arbiter rules. If the agent loses, their bond pays you."
            : t.status === "resolved"
              ? t.dispute?.ruling === "user_wins"
                ? `Escrow refunded and ${usdc(t.dispute?.slashed)} USDC slashed from the agent's bond to you.`
                : "The arbiter ruled for the agent; the escrow paid them."
              : t.kind === "cash_in"
                ? "Hand over the cash before time runs out. If you don't, the agent's USDC simply unlocks and nothing is owed."
                : "If time runs out, your USDC returns to you automatically."}
      </span>
    </div>
  );
}

function Step({ state, n, title, sub }: { state: "done" | "now" | "todo"; n: number; title: string; sub: string }) {
  return (
    <div className={`step ${state}`}>
      <div className="dot">{state === "done" ? <Icon name="check" size={14} strokeWidth={3} /> : n}</div>
      <div><div className="t">{title}</div><div className="s">{sub}</div></div>
    </div>
  );
}

function CashOutSteps({ t }: { t: TradeJson }) {
  const order = ["open", "accepted", "paid", "released"];
  const i = order.indexOf(t.status);
  const st = (n: number): "done" | "now" | "todo" => (i < 0 ? (n === 0 ? "done" : "todo") : n < i || (n === i && t.status === "released") ? "done" : n === i ? "now" : "todo");
  const name = t.agentName?.split(" ")[0] ?? "Agent";
  if (t.status === "disputed" || t.status === "resolved") {
    const ruled = t.status === "resolved";
    const won = t.dispute?.ruling === "user_wins";
    return (
      <div className="card steps">
        <Step state="done" n={1} title="USDC locked in escrow" sub={`Confirmed on Stellar · ${new Date(t.openedAt * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`} />
        <Step state="done" n={2} title="Dispute opened" sub={`Escrow frozen · ${t.dispute?.evidence.length ?? 0} evidence hash(es) on-chain`} />
        <Step state={ruled ? "done" : "now"} n={3} title={ruled ? `Arbiter ruled: ${won ? "you win" : `${name} wins`}` : "Arbiter reviewing"} sub={ruled ? "Ruling recorded in the disputes contract" : "Both sides can add evidence until the window closes"} />
        <Step state={ruled ? "done" : "todo"} n={4} title={won || !ruled ? "Refund + bond slash" : `USDC released to ${name}`} sub={won ? `You got your USDC back plus ${t.dispute?.slashed ? Number(t.dispute.slashed).toFixed(2) : "the trade amount"} USDC from ${name}'s bond` : ruled ? "Trade closed" : "If you win, the bond pays you"} />
      </div>
    );
  }
  return (
    <div className="card steps">
      <Step state="done" n={1} title="USDC locked in escrow" sub={`Confirmed on Stellar · ${new Date(t.openedAt * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`} />
      <Step state={i >= 1 ? (i >= 2 ? "done" : "now") : st(1)} n={2} title={t.method === "cash" ? (i >= 2 ? `${name} handed over your cash` : i >= 1 ? `Meet ${name} for your cash` : "Agent is getting your cash ready") : i >= 2 ? `${name} sent your money` : "Agent is sending your money"} sub={i >= 1 ? `${name} accepted · ${METHOD_LABEL[t.method].toLowerCase()}` : `Waiting for ${name} to accept`} />
      <Step state={i === 2 ? "now" : i > 2 ? "done" : "todo"} n={3} title="You confirm and show your code" sub="Release only after you check it arrived" />
      <Step state={t.status === "released" ? "done" : "todo"} n={4} title="USDC released to agent" sub="Trade complete" />
    </div>
  );
}

function CashInSteps({ t }: { t: TradeJson }) {
  const name = t.agentName?.split(" ")[0] ?? "Agent";
  const done = t.status === "released";
  return (
    <div className="card steps">
      <Step state="done" n={1} title={`${name} locked ${usdc(t.amount)} USDC for you`} sub="In escrow, backed by their bond" />
      <Step state={t.status === "accepted" ? "now" : "done"} n={2} title={`Hand ${local(t.meta.localAmount, t.meta.currency)} to ${name}`} sub={METHOD_LABEL[t.method]} />
      <Step state={done ? "done" : t.status === "paid" ? "now" : "todo"} n={3} title={`${name} counts it and releases`} sub="Their signature releases the escrow to you" />
      <Step state={done ? "done" : "todo"} n={4} title="USDC in your wallet" sub="Trade complete" />
    </div>
  );
}

function Actions({ t }: { t: TradeJson }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canDispute = ["open", "accepted", "paid"].includes(t.status);
  if (t.kind === "cash_in") {
    const ramp = rampFor(t.id);
    return (
      <>
        <ErrorBox error={error} />
        {t.status === "accepted" && ramp && (
          <button className="btn" disabled={busy} onClick={async () => {
            setBusy(true);
            try { await api.rampPaid(ramp.id, ramp.t); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
          }}><Busy busy={busy}>I&apos;ve handed over the cash</Busy></button>
        )}
        {t.status === "released" && <button className="btn" onClick={() => router.push(`/app/trade/${t.id}/receipt`)}>See receipt</button>}
        {canDispute && <Link href={`/app/trade/${t.id}/dispute`} className="link danger">Something&apos;s wrong · open a dispute</Link>}
      </>
    );
  }
  return (
    <>
      {["open", "accepted", "paid"].includes(t.status) && (
        <button className="btn" disabled={t.status === "open"} onClick={() => router.push(`/app/trade/${t.id}/release`)}>
          {t.status === "open" ? "Waiting for the agent to accept…" : "I've received the money"}
        </button>
      )}
      {["released", "refunded", "resolved"].includes(t.status) && <button className="btn" onClick={() => router.push(t.status === "released" ? `/app/trade/${t.id}/receipt` : "/app/home")}>{t.status === "released" ? "See receipt" : "Back to home"}</button>}
      {t.status === "disputed" && <div className="note"><Icon name="gavel" size={16} /> <span>Reason: {DISPUTE_REASONS[t.dispute?.reason ?? 0]}. {t.dispute?.evidence.length ?? 0} evidence hash(es) on-chain. The arbiter will rule; see <Link className="u b" href="/app/arbiter">arbiter console</Link>.</span></div>}
      {canDispute && <Link href={`/app/trade/${t.id}/dispute`} className="link danger">Something&apos;s wrong · open a dispute</Link>}
    </>
  );
}

function AgentHint({ t }: { t: TradeJson }) {
  return (
    <div className="note">
      <Icon name="agent" size={16} />
      <span>You&apos;re the agent on this trade. Manage it from <Link className="b u" href="/app/agent">Agent mode</Link>{t.kind === "cash_out" && t.status === "paid" ? ", then scan the user's release code." : "."}</span>
    </div>
  );
}
