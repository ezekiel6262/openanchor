"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { Asset, Horizon, Memo, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { parsePayUri, TESTNET, verifyPayUri } from "@openanchor/shared";
import { Icon } from "@/components/Icon";
import { Busy, ErrorBox, Spinner, TopBar, TxLink } from "@/components/ui";
import { api } from "@/lib/api";
import { short, usdc } from "@/lib/format";
import { useWallet } from "@/lib/useWallet";

/** The signing key a domain publishes for SEP-7 requests (from its stellar.toml). */
async function uriSigningKey(domain: string): Promise<string | null> {
  const r = await fetch(`https://${domain}/.well-known/stellar.toml`, { cache: "no-store" });
  if (!r.ok) return null;
  return (await r.text()).match(/^\s*URI_REQUEST_SIGNING_KEY\s*=\s*"([A-Z0-9]{56})"/m)?.[1] ?? null;
}

/**
 * Pay a SEP-7 request (web+stellar:pay?...): from a scanned QR, a pasted link,
 * or a web+stellar: link this browser hands to OpenAnchor. The request's
 * signature is checked against the key its origin_domain publishes.
 */
function PayInner() {
  const p = useSearchParams();
  const { wallet, balance, refreshBalance } = useWallet();
  const [raw, setRaw] = useState(p.get("uri") ?? "");
  const [verified, setVerified] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [hash, setHash] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<string | null>(null);

  const req = useMemo(() => {
    try {
      if (!raw) return null;
      // The signature covers the link exactly as written: decode only if it arrived still percent-encoded.
      return parsePayUri(raw.startsWith("web+stellar:") ? raw : decodeURIComponent(raw));
    } catch (e) {
      return e as Error;
    }
  }, [raw]);
  const ok = req && !(req instanceof Error) ? req : null;

  useEffect(() => {
    setVerified(null);
    if (!ok?.originDomain || !ok.signature) return setVerified(ok ? false : null);
    uriSigningKey(ok.originDomain).then((k) => setVerified(!!k && verifyPayUri(ok, k))).catch(() => setVerified(false));
  }, [ok]);

  const isUsdc = ok?.assetCode === "USDC";
  const asset = ok?.assetCode && ok.assetIssuer ? new Asset(ok.assetCode, ok.assetIssuer) : Asset.native();
  // Unknown until the balance loads: don't warn, but don't allow paying yet either.
  const enough = !isUsdc || !balance || Number(balance.usdc) >= Number(ok?.amount ?? 0);
  const [merchant, ...rest] = (ok?.msg ?? "").split(": ");

  // A charge made on OpenAnchor: once the payment is on the ledger, ask the
  // anchor to record it and fetch the receipt (the memo names the charge).
  const ours = !!ok?.memo?.startsWith("oa-pay-") && typeof window !== "undefined" && ok.originDomain === window.location.host;
  useEffect(() => {
    if (!hash || !ours || !ok?.memo) return;
    let alive = true;
    const memo = ok.memo;
    (async () => {
      for (let i = 0; i < 20 && alive; i++) {
        const c = await api.chargeByMemo(memo).then((x) => x.charge).catch(() => null);
        if (c?.status === "paid") return alive && setReceipt(c.id);
        await new Promise((res) => setTimeout(res, 2000));
      }
    })();
    return () => {
      alive = false;
    };
  }, [hash, ours, ok?.memo]);

  async function pay() {
    if (!wallet || !ok?.amount) return;
    setBusy(true);
    setError(null);
    try {
      const h = new Horizon.Server(TESTNET.horizonUrl);
      const acc = await h.loadAccount(wallet.publicKey);
      const memo = !ok.memo ? Memo.none() : ok.memoType === "MEMO_ID" ? Memo.id(ok.memo) : ok.memoType === "MEMO_HASH" ? Memo.hash(ok.memo) : Memo.text(ok.memo);
      const tx = new TransactionBuilder(acc, { fee: "1000", networkPassphrase: TESTNET.passphrase, memo })
        .addOperation(Operation.payment({ destination: ok.destination, asset, amount: ok.amount }))
        .setTimeout(60)
        .build();
      const { signedTxXdr } = await wallet.signer.signTransaction!(tx.toXDR(), { networkPassphrase: TESTNET.passphrase });
      const r = await h.submitTransaction(TransactionBuilder.fromXDR(signedTxXdr, TESTNET.passphrase));
      setHash(r.hash);
      refreshBalance();
    } catch (e) {
      const codes = (e as { response?: { data?: { extras?: { result_codes?: unknown } } } }).response?.data?.extras?.result_codes;
      setError(codes ? `Payment failed: ${JSON.stringify(codes)}` : (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (hash && ok) {
    return (
      <div className="phone yellow">
        <div className="screen">
          <TopBar back="/app/home" title="Paid" />
          <div className="col center" style={{ alignItems: "center", gap: 14, marginTop: 30 }}>
            <div style={{ width: 96, height: 96, borderRadius: 48, background: "var(--ink)", display: "flex", alignItems: "center", justifyContent: "center" }}><Icon name="check" size={48} color="var(--accent)" /></div>
            <h1 style={{ fontSize: 30 }}>Payment sent</h1>
            <div className="big-num" style={{ fontSize: 36 }}>{usdc(ok.amount, 4)} {ok.assetCode ?? "XLM"}</div>
            <span className="small b">to {merchant || short(ok.destination, 6)}</span>
          </div>
          <div className="card" style={{ padding: "4px 16px" }}>
            {rest.length > 0 && <div className="kv"><span className="k">For</span><span className="v">{rest.join(": ")}</span></div>}
            <div className="kv"><span className="k">Payment tx</span><span className="v"><TxLink hash={hash} /></span></div>
          </div>
          <div className="spacer" />
          {ours && !receipt && <span className="small center muted">Getting your receipt…</span>}
          {receipt && <Link className="btn" href={`/app/sale/${receipt}`}>View receipt</Link>}
          <Link className={receipt ? "small u center" : "btn"} href="/app/home">Done</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="phone">
      <div className="screen">
        <TopBar back="/app/home" title="Pay" sub={`Available ${usdc(balance?.usdc)} USDC`} />
        {!ok && (
          <>
            <span className="small muted">Scan a shop&apos;s payment QR from the Scan tab, or paste a Stellar payment link (web+stellar:pay…).</span>
            <textarea className="input" rows={4} placeholder="web+stellar:pay?destination=…" value={raw} onChange={(e) => setRaw(e.target.value.trim())} aria-label="Payment link" />
            {req instanceof Error && <ErrorBox error={req.message} />}
          </>
        )}
        {ok && (
          <>
            <div className="card dark col" style={{ gap: 10, padding: 22 }}>
              <span className="small" style={{ color: "#bdbdbd" }}>Pay</span>
              <span className="b" style={{ fontSize: 22 }}>{merchant || short(ok.destination, 6)}</span>
              {rest.length > 0 && <span className="small" style={{ color: "#e5e5e5" }}>{rest.join(": ")}</span>}
              <span className="big-num" style={{ fontSize: 40, color: "var(--accent)" }}>{ok.amount ? usdc(ok.amount, 4) : "—"} {ok.assetCode ?? "XLM"}</span>
            </div>
            <div className="card" style={{ padding: "4px 16px" }}>
              <div className="kv"><span className="k">To</span><span className="v mono">{short(ok.destination, 6)}</span></div>
              {ok.memo && <div className="kv"><span className="k">Memo</span><span className="v mono">{ok.memo}</span></div>}
              <div className="kv"><span className="k">Request</span><span className="v">
                {verified === null ? <Spinner /> : verified ? <span className="row" style={{ gap: 6 }}><Icon name="shield" size={16} color="var(--ok)" /> Signed by {ok.originDomain}</span> : <span style={{ color: "var(--danger)" }}>Not verified: check the shop before paying</span>}
              </span></div>
            </div>
            {!ok.amount && <ErrorBox error="This request has no amount." />}
            {!enough && <ErrorBox error="Not enough USDC in this wallet." />}
          </>
        )}
        <ErrorBox error={error} />
        <div className="spacer" />
        {ok && <button className="btn" disabled={!wallet || !balance || !ok.amount || !enough || busy || verified === null} onClick={pay}><Busy busy={busy}>Pay {ok.amount ? `${usdc(ok.amount, 4)} ${ok.assetCode ?? "XLM"}` : ""}</Busy></button>}
        <HandlerLink />
      </div>
    </div>
  );
}

/** Let this browser open web+stellar: links in OpenAnchor. */
function HandlerLink() {
  const [done, setDone] = useState(false);
  if (typeof navigator === "undefined" || !("registerProtocolHandler" in navigator)) return null;
  return (
    <button className="tiny link u" style={{ background: "none", border: "none", cursor: "pointer", color: "var(--ink-2)" }} onClick={() => {
      try {
        navigator.registerProtocolHandler("web+stellar", `${location.origin}/app/pay?uri=%s`);
        setDone(true);
      } catch {
        /* the browser said no */
      }
    }}>{done ? "Stellar payment links will open in OpenAnchor" : "Open Stellar payment links (web+stellar:) with OpenAnchor"}</button>
  );
}

export default function Pay() {
  return <Suspense><PayInner /></Suspense>;
}
