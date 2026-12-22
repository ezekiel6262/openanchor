"use client";
import { BottomNav, Spinner, TopBar, usePoll } from "@/components/ui";
import { ActivityRow } from "@/components/TradeRow";
import Link from "next/link";
import { formatLocal } from "@openanchor/shared";
import { Icon } from "@/components/Icon";
import { api, type ChargeJson } from "@/lib/api";
import { usdc } from "@/lib/format";
import { useWallet } from "@/lib/useWallet";

export default function Activity() {
  const { wallet } = useWallet();
  const { data } = usePoll(
    async () => {
      if (!wallet) return { mine: [], agent: [], bought: [], sold: [] };
      const pk = wallet.publicKey;
      const [mine, agent, bought, sold] = await Promise.all([
        api.trades({ user: pk }),
        api.trades({ agent: pk }),
        api.purchases(pk).catch(() => ({ charges: [] })),
        api.sales(pk).catch(() => ({ charges: [] })),
      ]);
      return { mine: mine.trades, agent: agent.trades, bought: bought.charges, sold: sold.charges };
    },
    6000,
    [wallet?.publicKey],
  );
  return (
    <div className="phone">
      <div className="screen with-nav">
        <TopBar title="Activity" />
        {!data && <div className="center"><Spinner /></div>}
        {data && (data.mine.length > 0 || (!data.bought.length && !data.sold.length && !data.agent.length)) && (
          <div className="card" style={{ padding: "4px 16px" }}>
            {data.mine.length === 0 && <div className="small muted" style={{ padding: "14px 0" }}>Nothing here yet. Cash in, cash out or pay a shop to start.</div>}
            {data.mine.map((t) => <ActivityRow key={t.id} t={t} />)}
          </div>
        )}
        {!!data?.bought.length && (
          <>
            <span className="section-title">Purchases</span>
            <div className="card" style={{ padding: "4px 16px" }}>{data.bought.map((c) => <SaleRow key={c.id} c={c} kind="bought" />)}</div>
          </>
        )}
        {!!data?.sold.length && (
          <>
            <span className="section-title">Sales</span>
            <div className="card" style={{ padding: "4px 16px" }}>{data.sold.map((c) => <SaleRow key={c.id} c={c} kind="sold" />)}</div>
          </>
        )}
        {!!data?.agent.length && (
          <>
            <span className="section-title">As an agent</span>
            <div className="card" style={{ padding: "4px 16px" }}>{data.agent.map((t) => <ActivityRow key={t.id} t={t} asAgent />)}</div>
          </>
        )}
      </div>
      <BottomNav />
    </div>
  );
}

/** A point-of-sale payment, opening its receipt. */
function SaleRow({ c, kind }: { c: ChargeJson; kind: "bought" | "sold" }) {
  const when = c.paidAt ? new Date(c.paidAt * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
  return (
    <Link href={`/app/sale/${c.id}`} className="row" style={{ padding: "12px 0", borderBottom: "1px solid var(--line)" }}>
      <div className="avatar soft"><Icon name="tag" size={18} /></div>
      <div className="col" style={{ flex: 1, gap: 2 }}>
        <span className="b" style={{ fontSize: 14 }}>{kind === "bought" ? `Paid ${c.merchantName}` : c.note ?? "Sale"}</span>
        <span className="small muted">{[kind === "bought" ? c.note : null, formatLocal(c.local, c.currency), when].filter(Boolean).join(" · ")}</span>
      </div>
      <span className="b">{kind === "bought" ? "-" : "+"}{usdc(c.amount)}</span>
    </Link>
  );
}
