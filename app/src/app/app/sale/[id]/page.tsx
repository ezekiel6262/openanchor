"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { formatLocal } from "@openanchor/shared";
import { Icon } from "@/components/Icon";
import { ErrorBox, Spinner, TopBar, TxLink, usePoll } from "@/components/ui";
import { api } from "@/lib/api";
import { short, usdc } from "@/lib/format";
import { useWallet } from "@/lib/useWallet";

/**
 * The receipt for one point-of-sale payment. Anyone with the link can open it
 * (merchant and customer alike); every figure on it comes from the charge the
 * anchor signed, and the payment itself links to the ledger.
 */
export default function Sale() {
  const { id } = useParams<{ id: string }>();
  const { wallet } = useWallet();
  const [copied, setCopied] = useState(false);
  const { data, error } = usePoll(async () => (await api.charge(id)).charge, 4000, [id]);
  const c = data;
  const me = wallet?.publicKey;
  const role = c && me ? (me === c.merchant ? "sale" : me === c.payer ? "purchase" : null) : null;
  const when = (s?: number) => (s ? new Date(s * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "—");

  async function share() {
    const url = window.location.href;
    if (navigator.share) await navigator.share({ title: `Receipt · ${c?.merchantName}`, url }).catch(() => {});
    else {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  }

  return (
    <div className="phone">
      <div className="screen">
        <TopBar back={role === "sale" ? "/app/charge" : "/app/activity"} title="Receipt" sub={role === "sale" ? "Your sale" : role === "purchase" ? "Your purchase" : undefined} />
        {!c && !error && <div className="center"><Spinner /></div>}
        {error && <ErrorBox error="This receipt doesn't exist." />}
        {c && (
          <>
            <div className="card col" style={{ gap: 6, padding: 22, alignItems: "center", textAlign: "center" }}>
              <span className="small muted">{c.merchantName}</span>
              <span className="big-num" style={{ fontSize: 34 }}>{formatLocal(c.local, c.currency)}</span>
              {c.note && <span className="b">{c.note}</span>}
              <span className="row" style={{ gap: 6, marginTop: 6, padding: "6px 12px", borderRadius: 999, fontSize: 13, fontWeight: 700, background: c.status === "paid" ? "var(--accent)" : "var(--line)" }}>
                {c.status === "paid" ? <><Icon name="check" size={14} /> Paid</> : c.expiresAt * 1000 < Date.now() ? "Expired, not paid" : "Waiting for payment"}
              </span>
            </div>
            <div className="card" style={{ padding: "4px 16px" }}>
              <div className="kv"><span className="k">Paid in USDC</span><span className="v">{usdc(c.amount, 4)} USDC</span></div>
              <div className="kv"><span className="k">Rate</span><span className="v">{c.rate.toLocaleString("en-US", { maximumFractionDigits: 2 })} {c.currency}/USDC</span></div>
              <div className="kv"><span className="k">Shop</span><span className="v mono">{short(c.merchant, 6)}</span></div>
              {c.payer && <div className="kv"><span className="k">Customer</span><span className="v mono">{short(c.payer, 6)}</span></div>}
              <div className="kv"><span className="k">{c.status === "paid" ? "Paid on" : "Created"}</span><span className="v">{when(c.paidAt ?? c.createdAt)}</span></div>
              <div className="kv"><span className="k">Payment memo</span><span className="v mono">{c.memo}</span></div>
              {c.paidTx && <div className="kv"><span className="k">On the ledger</span><span className="v"><TxLink hash={c.paidTx} /></span></div>}
              <div className="kv"><span className="k">Receipt no.</span><span className="v mono">{c.id}</span></div>
            </div>
            <span className="tiny muted">The item and price are kept by OpenAnchor; the ledger holds only the USDC payment and its memo. Paid straight to the shop, so refunds are up to the shop.</span>
            <div className="spacer" />
            <button className="btn" onClick={share}><Icon name="copy" size={18} /> {copied ? "Link copied" : "Share receipt"}</button>
            {role === "sale" && <Link className="small u center" href="/app/charge">New charge</Link>}
          </>
        )}
      </div>
    </div>
  );
}
