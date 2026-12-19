"use client";
import { BottomNav, Spinner, TopBar, usePoll } from "@/components/ui";
import { ActivityRow } from "@/components/TradeRow";
import { api } from "@/lib/api";
import { useWallet } from "@/lib/useWallet";

export default function Activity() {
  const { wallet } = useWallet();
  const { data } = usePoll(
    async () => {
      if (!wallet) return { mine: [], agent: [] };
      const [mine, agent] = await Promise.all([api.trades({ user: wallet.publicKey }), api.trades({ agent: wallet.publicKey })]);
      return { mine: mine.trades, agent: agent.trades };
    },
    6000,
    [wallet?.publicKey],
  );
  return (
    <div className="phone">
      <div className="screen with-nav">
        <TopBar title="Activity" />
        {!data && <div className="center"><Spinner /></div>}
        {data && (
          <div className="card" style={{ padding: "4px 16px" }}>
            {data.mine.length === 0 && <div className="small muted" style={{ padding: "14px 0" }}>No trades yet.</div>}
            {data.mine.map((t) => <ActivityRow key={t.id} t={t} />)}
          </div>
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
