"use client";
import Link from "next/link";
import { REFERENCE_RATES, type AgentView, type CashPoint } from "@openanchor/shared";
import { Icon } from "./Icon";
import { usdc } from "@/lib/format";

export function rating(a: AgentView): string {
  const r = (a.profile as { rating?: number } | undefined)?.rating;
  if (r) return r.toFixed(1);
  // Until rated: derive from on-chain record so the number always means something.
  const done = a.tradesCompleted + a.tradesRefunded + a.disputesLost;
  if (!done) return "New";
  return Math.max(1, 5 - (a.tradesRefunded + a.disputesLost * 2) / Math.max(1, done) * 5).toFixed(1);
}

export function completionRate(a: AgentView): string {
  const total = a.tradesCompleted + a.tradesRefunded + a.disputesLost;
  return total ? `${((a.tradesCompleted / total) * 100).toFixed(1)}%` : "—";
}

export function AgentCard({ a, href, best, currency }: { a: AgentView; href: string; best?: boolean; currency: string }) {
  const ref = REFERENCE_RATES[currency]?.rate ?? 0;
  const price = ref * (1 - a.rateBps / 10_000);
  const where = a.profile?.distanceKm ? `${a.profile.distanceKm} km away` : a.profile?.city ?? a.country;
  return (
    <Link href={href} className={`card tap col ${best ? "selected" : ""}`} style={{ gap: 12 }}>
      <div className="row">
        <div className="avatar">{a.profile?.initials ?? a.name.slice(0, 2).toUpperCase()}</div>
        <div className="col" style={{ flex: 1, gap: 2, minWidth: 0 }}>
          <div className="row" style={{ gap: 8 }}>
            <span className="b" style={{ fontSize: 15, whiteSpace: "nowrap" }}>{a.name}</span>
            {best && <span className="chip" style={{ padding: "3px 8px", fontSize: 11, background: "var(--accent)", whiteSpace: "nowrap" }}>Best</span>}
            {a.tier === "Verified" && <Icon name="shield" size={14} />}
          </div>
          <span className="small muted">{rating(a) === "New" ? "New agent" : `${rating(a)} rating`} · {where}</span>
        </div>
        <div className="col" style={{ alignItems: "flex-end", gap: 2 }}>
          <span className="b" style={{ fontSize: 14 }}>{price.toLocaleString("en-US", { maximumFractionDigits: 2 })}</span>
          <span className="tiny muted">{currency}/USDC · fee {(a.rateBps / 100).toFixed(1)}%</span>
        </div>
      </div>
      {a.profile?.cashPoint && <CashPointLine cp={a.profile.cashPoint} />}
      <div className="grid3" style={{ background: "var(--soft)", borderRadius: 14, padding: "10px 12px" }}>
        <Mini k="Bond locked" v={usdc(a.bond, 0)} />
        <Mini k="Trades" v={String(a.tradesCompleted)} />
        <Mini k="Pays in" v={a.profile?.avgPayMins ? `~${a.profile.avgPayMins} min` : "—"} />
      </div>
    </Link>
  );
}

/** The agent's cash point: where users collect or hand over cash. */
export function CashPointLine({ cp, dark }: { cp: CashPoint; dark?: boolean }) {
  return (
    <div className="row" style={{ gap: 8, alignItems: "flex-start" }}>
      <Icon name="pin" size={16} color={dark ? "var(--accent)" : "var(--ink)"} />
      <div className="col" style={{ gap: 1, minWidth: 0 }}>
        <span className="small b">Cash point: {cp.place}</span>
        <span className="tiny muted">{cp.area}{cp.hours ? ` · ${cp.hours}` : ""}</span>
      </div>
    </div>
  );
}

function Mini({ k, v }: { k: string; v: string }) {
  return (
    <div className="col" style={{ gap: 2 }}>
      <span className="tiny muted">{k}</span>
      <span className="b" style={{ fontSize: 14 }}>{v}</span>
    </div>
  );
}
