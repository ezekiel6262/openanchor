"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { Icon } from "@/components/Icon";
import { BottomNav, useCountdown, usePoll } from "@/components/ui";
import { api, type TradeJson } from "@/lib/api";
import { clock, short, usdc } from "@/lib/format";
import { useWallet } from "@/lib/useWallet";
import { ActivityRow } from "@/components/TradeRow";

const ACTIVE = ["open", "accepted", "paid", "disputed"];

export default function Home() {
  const router = useRouter();
  const { wallet, ready, balance } = useWallet();
  useEffect(() => {
    if (ready && !wallet) router.replace("/app");
  }, [ready, wallet, router]);
  const { data } = usePoll(() => (wallet ? api.trades({ user: wallet.publicKey }) : Promise.resolve({ trades: [] })), 5000, [wallet?.publicKey]);
  const trades = data?.trades ?? [];
  const active = trades.find((t) => ACTIVE.includes(t.status));
  const hour = new Date().getHours();
  const hello = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const name = wallet?.name || "Stellar user";
  const initials = name.split(/\s+/).map((p) => p[0]).join("").slice(0, 2).toUpperCase();

  return (
    <div className="phone">
      <div className="screen with-nav">
        <div className="row between">
          <div className="row" style={{ gap: 10 }}>
            <div className="avatar">{initials}</div>
            <div className="col" style={{ gap: 0 }}>
              <span className="small muted">{hello}</span>
              <span className="b" style={{ fontSize: 15 }}>{name}</span>
            </div>
          </div>
          <Link href="/app/activity" className="icon-btn" aria-label="Notifications"><Icon name="bell" /></Link>
        </div>

        <div className="card yellow col" style={{ gap: 18, padding: 22 }}>
          <div className="row between">
            <span className="b" style={{ fontSize: 13 }}>Wallet balance</span>
            <span className="chip dark">USDC</span>
          </div>
          <div className="col">
            <div className="big-num" style={{ fontSize: 42 }}>{balance ? usdc(balance.usdc) : "…"}</div>
            <div style={{ fontSize: 13, color: "var(--ink-2)" }}>
              On Stellar testnet · {short(wallet?.publicKey)} {wallet?.kind === "freighter" ? "· Freighter" : wallet?.kind === "passkey" ? "· Passkey" : ""}
            </div>
          </div>
          <div className="grid3" style={{ gridTemplateColumns: "repeat(4,1fr)" }}>
            <Action href="/app/cash?kind=in" icon="down" label="Cash in" dark />
            <Action href="/app/cash?kind=out" icon="up" label="Cash out" dark />
            <Action href="/app/send" icon="send" label="Send" />
            <Action href="/app/scan" icon="scan" label="Scan" />
          </div>
        </div>

        {active && <ActiveTrade t={active} />}

        <div className="row between">
          <span className="section-title">Recent activity</span>
          <Link href="/app/activity" className="small muted">See all</Link>
        </div>
        <div className="card" style={{ padding: "4px 16px" }}>
          {trades.length === 0 && <div className="small muted" style={{ padding: "14px 0" }}>No trades yet. Tap Cash out to start one.</div>}
          {trades.slice(0, 5).map((t) => <ActivityRow key={t.id} t={t} />)}
        </div>
      </div>
      <BottomNav />
    </div>
  );
}

function Action({ href, icon, label, dark }: { href: string; icon: string; label: string; dark?: boolean }) {
  return (
    <Link href={href} className="col" style={{ alignItems: "center", gap: 6, fontSize: 12, fontWeight: 600 }}>
      <div style={{ width: 52, height: 52, borderRadius: 18, background: dark ? "var(--ink)" : "#fff", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <Icon name={icon} size={22} color={dark ? "#fff" : "var(--ink)"} />
      </div>
      {label}
    </Link>
  );
}

function ActiveTrade({ t }: { t: TradeJson }) {
  const left = useCountdown(t.deadline);
  return (
    <Link href={`/app/trade/${t.id}`} className="card row" style={{ padding: 14 }}>
      <div style={{ width: 42, height: 42, borderRadius: 14, background: "var(--accent-soft)", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <Icon name="lock" />
      </div>
      <div className="col" style={{ flex: 1, gap: 2 }}>
        <span className="b" style={{ fontSize: 14 }}>{t.status === "disputed" ? "Dispute open" : "Trade in progress"}</span>
        <span className="small" style={{ color: "var(--muted-2)" }}>{usdc(t.amount)} USDC in escrow with {t.agentName}</span>
      </div>
      {t.status !== "disputed" && t.status !== "paid" && <span className="chip">{clock(left)}</span>}
    </Link>
  );
}
