"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { explainError, formatLocal, REFERENCE_RATES } from "@openanchor/shared";
import { Icon } from "@/components/Icon";
import { Busy, ErrorBox, Spinner, TopBar, TxLink, useCountdown, usePoll } from "@/components/ui";
import { anchorToken, api, type ChargeJson } from "@/lib/api";
import { clock, short, usdc } from "@/lib/format";
import { useWallet } from "@/lib/useWallet";

/**
 * Point of sale. The merchant types a price in local money and shows a QR
 * code: a signed SEP-7 request for the USDC at today's rate. Any Stellar wallet
 * that reads SEP-7 can pay it, OpenAnchor included; the USDC goes straight to
 * this wallet, and the screen turns green when the payment is on the ledger.
 */
export default function Charge() {
  const { wallet, refreshBalance } = useWallet();
  const [price, setPrice] = useState("");
  const [currency, setCurrency] = useState("NGN");
  const [note, setNote] = useState("");
  const [charge, setCharge] = useState<ChargeJson | null>(null);
  const [qr, setQr] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const left = useCountdown(charge?.status === "pending" ? charge.expiresAt : undefined);
  const { data: sales, setData: setSales } = usePoll(() => (wallet ? api.sales(wallet.publicKey).then((r) => r.charges) : Promise.resolve([])), 15000, [wallet?.publicKey]);

  // Watch for the customer's payment.
  useEffect(() => {
    if (!charge || charge.status === "paid") return;
    const t = setInterval(async () => {
      const r = await api.charge(charge.id).catch(() => null);
      if (r?.charge.status === "paid") {
        setCharge(r.charge);
        refreshBalance();
        if (wallet) api.sales(wallet.publicKey).then((x) => setSales(x.charges)).catch(() => {});
      }
    }, 2000);
    return () => clearInterval(t);
  }, [charge, refreshBalance, setSales, wallet]);

  async function create() {
    if (!wallet) return;
    setBusy(true);
    setError(null);
    try {
      const token = await anchorToken(wallet);
      const { charge: c } = await api.createCharge(token, { local: Number(price), currency, note: note.trim() || undefined, name: wallet.name });
      setQr(await QRCode.toDataURL(c.uri, { margin: 1, width: 640, errorCorrectionLevel: "M", color: { dark: "#111111", light: "#ffffff" } }));
      setCharge(c);
    } catch (e) {
      setError(explainError(e));
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    setCharge(null);
    setQr("");
    setPrice("");
    setNote("");
  }

  if (charge?.status === "paid") {
    return (
      <div className="phone yellow">
        <div className="screen">
          <TopBar back="/app/home" title="Charge" />
          <div className="col center" style={{ alignItems: "center", gap: 14, marginTop: 30 }}>
            <div style={{ width: 96, height: 96, borderRadius: 48, background: "var(--ink)", display: "flex", alignItems: "center", justifyContent: "center" }}><Icon name="check" size={48} color="var(--accent)" /></div>
            <h1 style={{ fontSize: 30 }}>Paid</h1>
            <div className="big-num" style={{ fontSize: 40 }}>{formatLocal(charge.local, charge.currency)}</div>
            <span className="small b">{usdc(charge.amount, 4)} USDC received in this wallet</span>
          </div>
          <div className="card" style={{ padding: "4px 16px" }}>
            {charge.note && <div className="kv"><span className="k">For</span><span className="v">{charge.note}</span></div>}
            <div className="kv"><span className="k">From</span><span className="v mono">{short(charge.payer, 6)}</span></div>
            <div className="kv"><span className="k">Payment tx</span><span className="v"><TxLink hash={charge.paidTx} /></span></div>
            <div className="kv"><span className="k">Rate</span><span className="v">{charge.rate.toLocaleString("en-US", { maximumFractionDigits: 2 })} {charge.currency}/USDC</span></div>
          </div>
          <div className="spacer" />
          <Link className="small u center" href={`/app/sale/${charge.id}`}>View and share the receipt</Link>
          <button className="btn" onClick={reset}>New charge</button>
        </div>
      </div>
    );
  }

  if (charge) {
    const expired = left <= 0;
    return (
      <div className="phone">
        <div className="screen">
          <TopBar back onBack={reset} title="Charge" sub={charge.merchantName} />
          <div className="col center" style={{ alignItems: "center", gap: 4 }}>
            <div className="big-num" style={{ fontSize: 40 }}>{formatLocal(charge.local, charge.currency)}</div>
            <span className="small muted">{usdc(charge.amount, 4)} USDC{charge.note ? ` · ${charge.note}` : ""}</span>
          </div>
          <div className="card col" style={{ alignItems: "center", gap: 12, padding: 20, borderRadius: 26 }}>
            {expired ? (
              <div style={{ width: 280, height: 280, display: "flex", alignItems: "center", justifyContent: "center" }}><button className="btn small" onClick={create}>Price expired · make a new QR</button></div>
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={qr} alt="Payment QR code" style={{ width: "100%", maxWidth: 290, aspectRatio: "1", imageRendering: "pixelated" }} />
            )}
            <div className="row small b" style={{ gap: 6 }}><Icon name="shield" size={16} color="var(--ok)" /> Signed SEP-7 request · {charge.uri.match(/origin_domain=([^&]+)/)?.[1]}</div>
            <div className="small muted center">Scan with OpenAnchor or any Stellar wallet. Price held for {clock(left)}.</div>
          </div>
          <div className="note"><Spinner /> <span>Waiting for the payment on Stellar…</span></div>
          <ErrorBox error={error} />
        </div>
      </div>
    );
  }

  const n = Number(price);
  const rate = REFERENCE_RATES[currency]?.rate ?? 0;
  return (
    <div className="phone">
      <div className="screen">
        <TopBar back="/app/home" title="Charge a customer" sub="Paid in USDC, straight to this wallet" />
        <label className="small b">Price</label>
        <div className="row" style={{ gap: 10 }}>
          <input className="input big-num" style={{ fontSize: 30, flex: 1 }} inputMode="decimal" placeholder="0" value={price} onChange={(e) => setPrice(e.target.value.replace(/[^\d.]/g, ""))} aria-label="Price" />
          <select className="input" style={{ width: 110 }} value={currency} onChange={(e) => setCurrency(e.target.value)} aria-label="Currency">
            {Object.keys(REFERENCE_RATES).map((c) => <option key={c}>{c}</option>)}
          </select>
        </div>
        <span className="small muted">{n > 0 && rate > 0 ? `≈ ${(n / rate).toFixed(4)} USDC at today's rate` : "The customer pays the USDC equivalent at today's live rate."}</span>
        <label className="small b">What&apos;s it for (optional)</label>
        <input className="input" placeholder="e.g. 2 bags of rice" maxLength={60} value={note} onChange={(e) => setNote(e.target.value)} />
        <ErrorBox error={error} />
        <button className="btn" disabled={!wallet || !(n > 0) || busy} onClick={create}><Busy busy={busy}>Show payment QR</Busy></button>
        {!!sales?.length && (
          <>
            <span className="section-title" style={{ marginTop: 8 }}>Recent sales</span>
            <div className="card" style={{ padding: "4px 16px" }}>
              {sales.map((s) => (
                <Link key={s.id} href={`/app/sale/${s.id}`} className="kv">
                  <span className="k">{s.note ?? "Sale"}<br /><span className="tiny muted">{new Date((s.paidAt ?? 0) * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span></span>
                  <span className="v">{formatLocal(s.local, s.currency)}<br /><span className="tiny">{usdc(s.amount, 2)} USDC</span></span>
                </Link>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
