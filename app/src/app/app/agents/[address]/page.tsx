"use client";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { explainError, METHOD_LABEL, toUnits, type MethodKey } from "@openanchor/shared";
import { CashPointLine, completionRate, rating } from "@/components/AgentCard";
import { Icon } from "@/components/Icon";
import { Busy, ErrorBox, Spinner, TopBar, usePoll } from "@/components/ui";
import { api } from "@/lib/api";
import { short, usdc, shortName } from "@/lib/format";
import { openCashOut, requestCashIn } from "@/lib/trading";
import { useWallet } from "@/lib/useWallet";

function ProfileInner() {
  const { address } = useParams<{ address: string }>();
  const p = useSearchParams();
  const router = useRouter();
  const { wallet, chain, deployment } = useWallet();
  const amount = p.get("amount") ?? "";
  const currency = p.get("currency") ?? "NGN";
  const method = (p.get("method") || "") as MethodKey | "";
  const kind = p.get("kind") ?? "out";
  const { data, error: loadErr } = usePoll(() => api.agent(address), 10_000, [address]);
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const a = data?.agent;

  async function start() {
    if (!a || !wallet || !method) return;
    setError(null);
    setBusy(true);
    try {
      const id =
        kind === "in"
          ? await requestCashIn(wallet, { agent: a.address, amount, currency, method }, setWait)
          : await openCashOut(await chain(), wallet, { agent: a.address, amount, currency, method, rateBps: a.rateBps });
      router.push(`/app/trade/${id}`);
    } catch (e) {
      setError(explainError(e));
      setBusy(false);
      setWait(null);
    }
  }

  if (!a) return <div className="phone"><div className="screen"><TopBar back /><ErrorBox error={loadErr} />{!loadErr && <div className="center"><Spinner /></div>}</div></div>;
  const covers = amount ? toUnits(a.maxTrade) >= toUnits(Number(amount).toFixed(7)) : false;
  const since = new Date(a.registeredAt * 1000).toLocaleString("en-US", { month: "short", year: "numeric" });

  return (
    <div className="phone">
      <div style={{ background: "var(--accent)", borderRadius: "0 0 28px 28px", padding: "22px 20px 20px", display: "flex", flexDirection: "column", gap: 18 }}>
        <TopBar back action={<span className="icon-btn" aria-label="Message agent" style={{ border: "none" }}><Icon name="chat" /></span>} />
        <div className="row" style={{ gap: 14 }}>
          <div className="avatar lg">{a.profile?.initials}</div>
          <div className="col">
            <h1 style={{ fontSize: 26 }}>{a.name}</h1>
            <div className="row small b" style={{ gap: 6 }}>
              <Icon name="star" size={14} fill="var(--ink)" /> {rating(a)} · Agent since {since}
              {a.tier === "Verified" && <span className="chip dark" style={{ padding: "2px 8px" }}>Verified</span>}
            </div>
          </div>
        </div>
        <div className="card dark row between">
          <div className="col">
            <span className="small" style={{ color: "#bdbdbd" }}>Bond locked on-chain</span>
            <span className="big-num" style={{ fontSize: 26 }}>{usdc(a.bond, 0)} USDC</span>
            <a className="tiny" style={{ color: "#bdbdbd" }} href={`https://stellar.expert/explorer/testnet/contract/${deployment?.contracts.registry}`} target="_blank" rel="noreferrer">
              Registry {short(deployment?.contracts.registry, 5)} · free {usdc(a.freeCapacity, 0)}
            </a>
          </div>
          {amount && <span className="chip" style={{ background: covers ? "var(--accent)" : "#ffe7e5" }}>{covers ? "Covers you" : "Too small"}</span>}
        </div>
      </div>
      <div className="screen">
        <div className="grid2">
          <Stat k="Completed trades" v={String(a.tradesCompleted)} />
          <Stat k="Completion rate" v={completionRate(a)} />
          <Stat k="Avg. pay time" v={a.profile?.avgPayMins ? `${a.profile.avgPayMins} min` : "—"} />
          <Stat k="Disputes lost" v={String(a.disputesLost)} />
        </div>
        {a.profile?.cashPoint && (
          <div className="col" style={{ gap: 10 }}>
            <span className="section-title">Cash point</span>
            <div className="card"><CashPointLine cp={a.profile.cashPoint} /></div>
          </div>
        )}
        <div className="col" style={{ gap: 10 }}>
          <span className="section-title">Pays out by</span>
          <div className="pill-tabs">{a.methods.map((m) => <span key={m} className="chip white">{METHOD_LABEL[m]}</span>)}</div>
        </div>
        {!!a.profile?.reviews?.length && (
          <div className="col" style={{ gap: 10 }}>
            <span className="section-title">Latest reviews</span>
            {a.profile.reviews.map((r) => <div key={r} className="card small">&ldquo;{r}&rdquo;</div>)}
          </div>
        )}
        <div className="small muted">Reputation is read from the registry contract: {a.tradesCompleted} completed, {a.tradesRefunded} timed out, {a.disputesLost} disputes lost, {usdc(a.slashedTotal)} USDC slashed. It can&apos;t be reset.</div>
        <div className="spacer" />
        <ErrorBox error={error} />
        {wait && <div className="note"><Spinner /> {wait}</div>}
        {amount && method ? (
          <button className="btn" disabled={busy || !covers || !wallet || wallet.publicKey === a.address} onClick={start}>
            <Busy busy={busy}>
              <Icon name="lock" /> {kind === "in" ? `Ask ${shortName(a.name, "the agent")} to lock ${amount} USDC` : `Lock ${amount} USDC and start trade`}
            </Busy>
          </button>
        ) : (
          <button className="btn" onClick={() => router.push("/app/cash")}>Start a trade</button>
        )}
      </div>
    </div>
  );
}

function Stat({ k, v }: { k: string; v: string }) {
  return <div className="stat"><span className="k">{k}</span><span className="v">{v}</span></div>;
}

export default function AgentProfile() {
  return <Suspense><ProfileInner /></Suspense>;
}
