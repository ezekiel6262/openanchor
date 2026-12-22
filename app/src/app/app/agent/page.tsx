"use client";
import Link from "next/link";
import { useState } from "react";
import {
  explainError,
  METHOD,
  METHOD_LABEL,
  REFERENCE_RATES,
  send,
  sha256,
  toUnits,
  type AgentView,
  type MethodKey,
} from "@openanchor/shared";
import { CashPointLine, rating } from "@/components/AgentCard";
import { Icon } from "@/components/Icon";
import { BottomNav, Busy, ErrorBox, Spinner, Toast, TopBar, usePoll } from "@/components/ui";
import { anchorToken, api, type TradeJson } from "@/lib/api";
import { local, short, usdc } from "@/lib/format";
import { WINDOW_SECS } from "@/lib/trading";
import { useWallet } from "@/lib/useWallet";

export default function AgentMode() {
  const { wallet, chain, balance } = useWallet();
  const { data, setData } = usePoll(
    async () => {
      if (!wallet) return null;
      const [agent, trades, requests] = await Promise.all([
        api.agent(wallet.publicKey).then((r) => r.agent).catch(() => null),
        api.trades({ agent: wallet.publicKey }).then((r) => r.trades),
        api.requests(wallet.publicKey).then((r) => r.requests),
      ]);
      return { agent, trades, requests };
    },
    4000,
    [wallet?.publicKey],
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [panel, setPanel] = useState<"topup" | "rates" | null>(null);

  /** Run a signed contract call, then refresh the agent and the affected trade. */
  async function act(key: string, fn: () => Promise<{ hash: string }>, tradeId?: number, label?: string) {
    setBusy(key);
    setError(null);
    try {
      const r = await fn();
      if (tradeId) await api.refreshTrade(tradeId, label, r.hash);
      if (wallet) {
        const a = await api.refreshAgent(wallet.publicKey).then((x) => x.agent).catch(() => null);
        setData((d) => (d ? { ...d, agent: a } : d));
      }
      setToast("Confirmed on Stellar");
      return true;
    } catch (e) {
      setError(explainError(e));
      return false;
    } finally {
      setBusy(null);
    }
  }

  if (!wallet) {
    return (
      <div className="phone dark"><div className="screen with-nav"><TopBar title="Agent mode" /><Link className="btn accent" href="/app">Create a wallet first</Link></div><BottomNav /></div>
    );
  }
  if (!data) return <div className="phone dark"><div className="screen"><TopBar back="/app/home" title="Agent mode" /><div className="center"><Spinner /></div></div></div>;
  if (!data.agent) return <Register onDone={(a) => setData((d) => (d ? { ...d, agent: a } : d))} />;

  const a = data.agent;
  const pct = Number(a.bond) > 0 ? (Number(a.locked) / Number(a.bond)) * 100 : 0;
  const earned = data.trades
    .filter((t) => t.status === "released" || (t.status === "resolved" && t.dispute?.ruling === "agent_wins"))
    .reduce((s, t) => s + (Number(t.amount) * t.rateBps) / 10_000, 0);
  const open = data.trades.filter((t) => ["open", "accepted", "paid"].includes(t.status));
  const waiting = open.length + data.requests.length;

  return (
    <div className="phone dark">
      <div className="screen with-nav" style={{ paddingBottom: 0 }}>
        <TopBar
          back="/app/home"
          title="Agent mode"
          action={
            <button
              className="chip"
              style={{ background: a.online ? "var(--accent)" : "#3a3a3a", color: a.online ? "var(--ink)" : "#fff", border: "none", height: 36, cursor: "pointer" }}
              disabled={!!busy}
              onClick={async () => {
                const c = await chain();
                act("online", async () => send(await c.registry.update_profile({ agent: a.address, methods: flags(a.methods), rate_bps: a.rateBps, online: !a.online })));
              }}
            >
              <span style={{ width: 8, height: 8, borderRadius: 4, background: a.online ? "var(--ok)" : "#999" }} /> {busy === "online" ? "…" : a.online ? "Online" : "Offline"}
            </button>
          }
        />
        <div className="card yellow col" style={{ gap: 14, color: "var(--ink)" }}>
          <div className="row between small b"><span>Your bond</span><span>Locked on-chain</span></div>
          <div className="big-num" style={{ fontSize: 40 }}>{usdc(a.bond)} USDC</div>
          <div className="row between small b"><span>In open trades {usdc(a.locked, 0)}</span><span>Free capacity {usdc(a.freeCapacity, 0)}</span></div>
          <div className="progress"><i style={{ width: `${pct}%` }} /></div>
          <div className="small" style={{ color: "var(--ink-2)" }}>{a.tier} tier · max {usdc(a.maxTrade, 0)} USDC per trade{a.tier === "Basic" ? " (the operator can raise verified agents to 10,000)" : ""}</div>
          <div className="grid2">
            <button className="btn small" style={{ width: "100%" }} onClick={() => setPanel(panel === "topup" ? null : "topup")}>Top up bond</button>
            <button className="btn small accent" style={{ width: "100%", border: "1.5px solid var(--ink)" }} onClick={() => setPanel(panel === "rates" ? null : "rates")}>Set rates</button>
          </div>
          {panel === "topup" && <TopUp a={a} max={balance?.usdc} busy={busy === "topup"} onSubmit={async (amt) => {
            const c = await chain();
            if (await act("topup", async () => send(await c.registry.deposit_bond({ agent: a.address, amount: toUnits(amt) })))) setPanel(null);
          }} />}
          {panel === "rates" && <Rates a={a} busy={busy === "rates"} onSubmit={async (bps, methods) => {
            const c = await chain();
            if (await act("rates", async () => send(await c.registry.update_profile({ agent: a.address, methods: flags(methods), rate_bps: bps, online: a.online })))) setPanel(null);
          }} />}
        </div>
        <Link href="/app/charge" className="btn small" style={{ width: "100%", background: "#1c1c1c", color: "#fff", border: "1.5px solid #3a3a3a" }}><Icon name="tag" size={16} color="var(--accent)" /> Charge a customer (point of sale)</Link>
        {a.methods.includes("cash") && <CashPointCard a={a} onSaved={(n) => { setData((d) => (d ? { ...d, agent: n } : d)); setToast("Cash point saved"); }} />}
        <div className="grid3">
          <div className="stat"><span className="k">Earned</span><span className="v">{earned.toFixed(2)}</span></div>
          <div className="stat"><span className="k">Trades</span><span className="v">{a.tradesCompleted}</span></div>
          <div className="stat"><span className="k">Rating</span><span className="v">{rating(a)}</span></div>
        </div>
        <ErrorBox error={error} />
      </div>
      <div style={{ background: "var(--bg)", color: "var(--ink)", borderRadius: "28px 28px 0 0", marginTop: 18, padding: "22px 20px 110px", display: "flex", flexDirection: "column", gap: 12, flex: 1 }}>
        <div className="row between"><span className="section-title">Incoming requests</span><span className="small muted">{waiting} waiting</span></div>
        {waiting === 0 && <div className="small muted">No requests right now. Stay online: users only see agents whose free bond covers their trade.</div>}
        {data.requests.map((r) => (
          <Req key={r.id} tag="IN" title={`Cash in · ${usdc(r.amount)} USDC`} sub={`${METHOD_LABEL[r.method as MethodKey]} · user pays ${local(r.localAmount, r.currency)}`}
            button={<button className="btn small" disabled={!!busy} onClick={async () => {
              const c = await chain();
              let tradeId = 0;
              const ok = await act(r.id, async () => {
                const out = await send<bigint>(await c.escrow.open_trade({
                  kind: 1, funder: a.address, user: r.account, agent: a.address, amount: toUnits(r.amount), method: METHOD[r.method as MethodKey],
                  rate_bps: a.rateBps, quote_hash: sha256(JSON.stringify(r)), window_secs: BigInt(WINDOW_SECS),
                }));
                tradeId = Number(out.result);
                return out;
              });
              if (ok && tradeId) await api.linkRequest(r.id, tradeId);
            }}><Busy busy={busy === r.id}>Lock USDC</Busy></button>} />
        ))}
        {open.map((t) => <TradeReq key={t.id} t={t} busy={busy} act={act} chain={chain} />)}
        {data.trades.filter((t) => !open.includes(t)).length > 0 && (
          <Link href="/app/activity" className="small muted center">{data.trades.length - open.length} closed trades · see activity</Link>
        )}
        <div className="tiny muted center">Agent {short(a.address, 6)} · registry reputation: {a.tradesCompleted} done, {a.tradesRefunded} timed out, {a.disputesLost} disputes lost</div>
      </div>
      <Toast msg={toast} onDone={() => setToast(null)} />
      <BottomNav />
    </div>
  );
}

const flags = (m: MethodKey[]) => m.reduce((f, k) => f | METHOD[k], 0);

function TradeReq({ t, busy, act, chain }: {
  t: TradeJson;
  busy: string | null;
  act: (key: string, fn: () => Promise<{ hash: string }>, tradeId?: number, label?: string) => Promise<boolean>;
  chain: () => Promise<import("@openanchor/shared").Clients>;
}) {
  const [ref, setRef] = useState("");
  const out = t.kind === "cash_out";
  const k = `t${t.id}`;
  const title = `${out ? "Cash out" : "Cash in"} · ${usdc(t.amount)} USDC`;
  const sub = `${METHOD_LABEL[t.method]} · ${out ? "you pay" : "user pays"} ${local(t.meta.localAmount, t.meta.currency)}${t.meta.payoutDetails ? ` to ${t.meta.payoutDetails}` : ""}`;
  if (out && t.status === "open") {
    return <Req tag="OUT" title={title} sub={sub} button={<button className="btn small" disabled={!!busy} onClick={async () => {
      const c = await chain();
      act(k, async () => send(await c.escrow.accept({ id: BigInt(t.id) })), t.id, "accept");
    }}><Busy busy={busy === k}>Accept</Busy></button>} />;
  }
  if (out && t.status === "accepted") {
    return (
      <div className="card col" style={{ gap: 10 }}>
        <Req bare tag="OUT" title={title} sub={sub} />
        <input className="input" placeholder={t.method === "cash" ? "Cash receipt number (only its hash goes on-chain)" : "Transfer reference (only its hash goes on-chain)"} value={ref} onChange={(e) => setRef(e.target.value)} />
        <button className="btn small" style={{ width: "100%" }} disabled={!!busy || !ref.trim()} onClick={async () => {
          const c = await chain();
          act(k, async () => send(await c.escrow.mark_sent({ id: BigInt(t.id), receipt_hash: sha256(ref.trim()) })), t.id, "mark_sent");
        }}><Busy busy={busy === k}>{t.method === "cash" ? <>I&apos;ve handed over the cash</> : <>I&apos;ve sent the money</>}</Busy></button>
      </div>
    );
  }
  if (out && t.status === "paid") {
    return <Req tag="OUT" title={title} sub="Waiting for the user's release code" button={
      <div className="col" style={{ gap: 6, alignItems: "flex-end" }}>
        <Link className="btn small" href="/app/scan">Scan code</Link>
        <Link className="tiny link u" href={`/app/trade/${t.id}/dispute`}>User not confirming?</Link>
      </div>} />;
  }
  if (!out && (t.status === "accepted" || t.status === "paid")) {
    return <Req tag="IN" title={title} sub={`${sub} · count it before releasing`} button={<button className="btn small" disabled={!!busy} onClick={async () => {
      const c = await chain();
      act(k, async () => send(await c.escrow.release({ id: BigInt(t.id) })), t.id, "release");
    }}><Busy busy={busy === k}>Release</Busy></button>} />;
  }
  return <Req tag={out ? "OUT" : "IN"} title={title} sub={t.status} />;
}

function Req({ tag, title, sub, button, bare }: { tag: string; title: string; sub: string; button?: React.ReactNode; bare?: boolean }) {
  const body = (
    <div className="row">
      <div className="avatar soft" style={{ background: "var(--accent-soft)", fontSize: 11 }}>{tag}</div>
      <div className="col" style={{ flex: 1, gap: 2 }}><span className="b" style={{ fontSize: 14 }}>{title}</span><span className="small muted">{sub}</span></div>
      {button}
    </div>
  );
  return bare ? body : <div className="card">{body}</div>;
}

function TopUp({ a, max, busy, onSubmit }: { a: AgentView; max?: string; busy: boolean; onSubmit: (amt: string) => void }) {
  const [amt, setAmt] = useState("100");
  return (
    <div className="col" style={{ gap: 8 }}>
      <input className="input" inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value)} aria-label="Amount" />
      <button className="btn small" style={{ width: "100%" }} disabled={busy || !(Number(amt) > 0)} onClick={() => onSubmit(Number(amt).toFixed(7))}>
        <Busy busy={busy}>Lock {amt} more USDC (wallet has {usdc(max)})</Busy>
      </button>
      <span className="tiny" style={{ color: "var(--ink-2)" }}>Current bond {usdc(a.bond)}. Withdrawing takes a 7-day unbonding period, so recent trades can still be disputed.</span>
    </div>
  );
}

function Rates({ a, busy, onSubmit }: { a: AgentView; busy: boolean; onSubmit: (bps: number, methods: MethodKey[]) => void }) {
  const [pct, setPct] = useState((a.rateBps / 100).toFixed(2));
  const [methods, setMethods] = useState<MethodKey[]>(a.methods);
  const toggle = (m: MethodKey) => setMethods((s) => (s.includes(m) ? s.filter((x) => x !== m) : [...s, m]));
  return (
    <div className="col" style={{ gap: 8 }}>
      <label className="small b">Your fee (%)</label>
      <input className="input" inputMode="decimal" value={pct} onChange={(e) => setPct(e.target.value)} />
      <div className="pill-tabs">{(Object.keys(METHOD) as MethodKey[]).map((m) => <button key={m} className={`pill ${methods.includes(m) ? "on" : ""}`} onClick={() => toggle(m)}>{METHOD_LABEL[m]}</button>)}</div>
      <button className="btn small" style={{ width: "100%" }} disabled={busy || !methods.length} onClick={() => onSubmit(Math.round(Number(pct) * 100), methods)}><Busy busy={busy}>Save on-chain</Busy></button>
    </div>
  );
}

/**
 * Where users meet this agent for cash: a shop, kiosk or stall. Users only see
 * cash-meetup agents that have one. Saved with a SEP-10 sign-in (a signed
 * challenge, no transaction, no fee).
 */
function CashPointCard({ a, onSaved }: { a: AgentView; onSaved: (a: AgentView) => void }) {
  const { wallet } = useWallet();
  const cp = a.profile?.cashPoint;
  const [editing, setEditing] = useState(!cp);
  const [place, setPlace] = useState(cp?.place ?? "");
  const [area, setArea] = useState(cp?.area ?? "");
  const [hours, setHours] = useState(cp?.hours ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputStyle = { color: "var(--ink)" };

  if (!editing && cp) {
    return (
      <div className="card col" style={{ gap: 10, background: "#1c1c1c", color: "#fff" }}>
        <div className="row between"><span className="small b">Your cash point</span><button className="tiny link u" style={{ color: "var(--accent)", background: "none", border: "none", cursor: "pointer" }} onClick={() => setEditing(true)}>Edit</button></div>
        <CashPointLine cp={cp} dark />
      </div>
    );
  }
  return (
    <div className="card col" style={{ gap: 10, background: "#1c1c1c", color: "#fff" }}>
      <span className="small b">Your cash point</span>
      <span className="tiny" style={{ color: "#bdbdbd" }}>Where users meet you for cash: your shop, kiosk or stall. Users only see cash-meetup agents with a cash point.</span>
      <input className="input" placeholder="Shop or landmark, e.g. Shop 12, Allen Avenue" value={place} onChange={(e) => setPlace(e.target.value)} style={inputStyle} />
      <div className="grid2">
        <input className="input" placeholder="Area, city" value={area} onChange={(e) => setArea(e.target.value)} style={inputStyle} />
        <input className="input" placeholder="Hours, e.g. 9am–7pm" value={hours} onChange={(e) => setHours(e.target.value)} style={inputStyle} />
      </div>
      <ErrorBox error={error} />
      <button className="btn small accent" style={{ width: "100%" }} disabled={busy || !place.trim() || !area.trim()} onClick={async () => {
        if (!wallet) return;
        setBusy(true);
        setError(null);
        try {
          const token = await anchorToken(wallet);
          const r = await api.setCashPoint(a.address, token, { place, area, hours });
          setEditing(false);
          onSaved(r.agent);
        } catch (e) {
          setError(explainError(e));
        } finally {
          setBusy(false);
        }
      }}><Busy busy={busy}>Save cash point</Busy></button>
    </div>
  );
}

function Register({ onDone }: { onDone: (a: AgentView) => void }) {
  const { wallet, chain, balance } = useWallet();
  const [name, setName] = useState(wallet?.name ?? "");
  const [currency, setCurrency] = useState("NGN");
  const [methods, setMethods] = useState<MethodKey[]>(["bank", "cash"]);
  const [pct, setPct] = useState("0.6");
  const [bond, setBond] = useState("300");
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toggle = (m: MethodKey) => setMethods((s) => (s.includes(m) ? s.filter((x) => x !== m) : [...s, m]));

  async function go() {
    if (!wallet) return;
    setError(null);
    try {
      const c = await chain();
      setStep("Registering on-chain…");
      await send(await c.registry.register_agent({ agent: wallet.publicKey, name: name.trim() || "New agent", country: REFERENCE_RATES[currency].country, methods: flags(methods), rate_bps: Math.round(Number(pct) * 100) }));
      setStep("Locking your bond…");
      await send(await c.registry.deposit_bond({ agent: wallet.publicKey, amount: toUnits(Number(bond).toFixed(7)) }));
      setStep("Reading it back…");
      // RPC reads can trail the ledger the tx landed in by a moment.
      let a = (await api.refreshAgent(wallet.publicKey)).agent;
      for (let i = 0; i < 6 && Number(a.bond) < Number(bond); i++) {
        await new Promise((r) => setTimeout(r, 1500));
        a = (await api.refreshAgent(wallet.publicKey)).agent;
      }
      onDone(a);
    } catch (e) {
      setError(explainError(e));
      setStep(null);
    }
  }

  return (
    <div className="phone dark">
      <div className="screen with-nav">
        <TopBar back="/app/home" title="Become an agent" />
        <div className="card yellow col" style={{ color: "var(--ink)", gap: 8 }}>
          <h2 style={{ fontSize: 22 }}>Lock a bond, set your rate, start earning</h2>
          <span className="small" style={{ color: "var(--ink-2)", lineHeight: 1.5 }}>Your bond sets how much you can trade at once. If you cheat, it pays the user back. Your record lives on-chain and follows you.</span>
        </div>
        <label className="small b">Display name</label>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name or shop name" style={{ color: "var(--ink)" }} />
        <label className="small b">Local currency</label>
        <select className="input" value={currency} onChange={(e) => setCurrency(e.target.value)} style={{ color: "var(--ink)" }}>
          {Object.entries(REFERENCE_RATES).map(([c, v]) => <option key={c} value={c}>{c} · {v.name}</option>)}
        </select>
        <label className="small b">Payout methods</label>
        <div className="pill-tabs">{(Object.keys(METHOD) as MethodKey[]).map((m) => <button key={m} className={`pill ${methods.includes(m) ? "on" : ""}`} style={methods.includes(m) ? { background: "var(--accent)", color: "var(--ink)" } : { color: "var(--ink)" }} onClick={() => toggle(m)}>{METHOD_LABEL[m]}</button>)}</div>
        <div className="grid2">
          <div className="col"><label className="small b">Fee (%)</label><input className="input" inputMode="decimal" value={pct} onChange={(e) => setPct(e.target.value)} style={{ color: "var(--ink)" }} /></div>
          <div className="col"><label className="small b">Bond (USDC)</label><input className="input" inputMode="decimal" value={bond} onChange={(e) => setBond(e.target.value)} style={{ color: "var(--ink)" }} /></div>
        </div>
        <span className="small" style={{ color: "#bdbdbd" }}>Wallet has {usdc(balance?.usdc)} USDC. New agents start on the Basic tier (500 USDC per trade).</span>
        <ErrorBox error={error} />
        <button className="btn accent" disabled={!!step || !methods.length || !(Number(bond) > 0)} onClick={go}>{step ? <><Spinner /> {step}</> : `Register and lock ${bond} USDC`}</button>
      </div>
      <BottomNav />
    </div>
  );
}
