"use client";
import Link from "next/link";
import type { TradeJson } from "@/lib/api";
import { usdc } from "@/lib/format";

export function ActivityRow({ t, asAgent }: { t: TradeJson; asAgent?: boolean }) {
  const out = t.kind === "cash_out";
  const label = asAgent ? (out ? "Cash out from user" : "Cash in for user") : out ? `Cash out to ${t.agentName ?? "agent"}` : `Cash in from ${t.agentName ?? "agent"}`;
  const statusLabel: Record<string, string> = {
    open: "Waiting for agent", accepted: "Agent is paying", paid: "Confirm receipt", released: "Released",
    refunded: "Refunded", disputed: "Dispute open", resolved: t.dispute?.ruling === "user_wins" ? "Dispute won · agent slashed" : "Dispute ruled",
  };
  const sign = asAgent ? (out ? "+" : "-") : out ? "-" : "+";
  const neutral = t.status === "refunded" || (t.status === "resolved" && t.dispute?.ruling === "user_wins" && !asAgent && out);
  return (
    <Link href={`/app/trade/${t.id}`} className="row" style={{ padding: "12px 0", borderBottom: "1px solid var(--line)" }}>
      <div className="avatar soft">{t.agentInitials ?? "OA"}</div>
      <div className="col" style={{ flex: 1, gap: 2 }}>
        <span className="b" style={{ fontSize: 14 }}>{label}</span>
        <span className="small muted">{t.method === "bank" ? "Bank transfer" : t.method === "cash" ? "Cash meetup" : "Mobile money"} · {statusLabel[t.status]}</span>
      </div>
      <span className="b">{neutral ? "" : sign}{usdc(t.amount)}</span>
    </Link>
  );
}
