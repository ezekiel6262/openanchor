"use client";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { METHOD_LABEL, type MethodKey } from "@openanchor/shared";
import { AgentCard } from "@/components/AgentCard";
import { Icon } from "@/components/Icon";
import { BottomNav, ErrorBox, Spinner, TopBar, usePoll } from "@/components/ui";
import { api } from "@/lib/api";
import { useWallet } from "@/lib/useWallet";

const SORTS = [
  { key: "best_rate", label: "Best rate" },
  { key: "fastest", label: "Fastest" },
  { key: "highest_bond", label: "Highest bond" },
];

function AgentsInner() {
  const p = useSearchParams();
  const { wallet } = useWallet();
  const amount = p.get("amount") ?? "";
  const currency = p.get("currency") ?? "NGN";
  const method = (p.get("method") ?? "") as MethodKey | "";
  const kind = p.get("kind") ?? "out";
  const [sort, setSort] = useState("best_rate");
  const browsing = !amount;
  const { data, error } = usePoll(
    () => (browsing ? api.allAgents() : api.agents({ amount, currency, method, sort, exclude: wallet?.publicKey })),
    8000,
    [amount, currency, method, sort, wallet?.publicKey],
  );
  const agents = data?.agents ?? [];
  const qs = new URLSearchParams({ amount, currency, method, kind }).toString();

  return (
    <div className="phone">
      <div className={`screen ${browsing ? "with-nav" : ""}`}>
        <TopBar
          back={browsing ? undefined : `/app/cash?${qs}`}
          title={browsing ? "Agents" : "Choose an agent"}
          sub={browsing ? `${agents.length} bonded agents on testnet` : `${amount} USDC · ${method ? METHOD_LABEL[method] : "Any method"}`}
          action={<span className="icon-btn" aria-label="Filters"><Icon name="filter" /></span>}
        />
        {!browsing && (
          <>
            <div className="pill-tabs">
              {SORTS.map((s) => (
                <button key={s.key} className={`pill ${sort === s.key ? "on" : ""}`} onClick={() => setSort(s.key)}>{s.label}</button>
              ))}
            </div>
            <div className="note">
              <Icon name="shield" size={16} />
              <span>Only agents whose bond covers your {amount} USDC are shown. If one fails to pay, you&apos;re refunded from it.</span>
            </div>
          </>
        )}
        <ErrorBox error={error} />
        {!data && <div className="center"><Spinner /></div>}
        {data && agents.length === 0 && (
          <div className="card small muted">No online agent in this corridor can cover {amount} USDC by {method ? METHOD_LABEL[method] : "this method"} right now. Try a smaller amount or another method.</div>
        )}
        {agents.map((a, i) => (
          <AgentCard key={a.address} a={a} best={!browsing && i === 0 && sort === "best_rate"} currency={browsing ? (a.country === "GH" ? "GHS" : "NGN") : currency} href={`/app/agents/${a.address}?${qs}`} />
        ))}
      </div>
      {browsing && <BottomNav />}
    </div>
  );
}

export default function Agents() {
  return <Suspense><AgentsInner /></Suspense>;
}
