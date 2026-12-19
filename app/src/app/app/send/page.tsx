"use client";
import { useState } from "react";
import { Asset, Horizon, Operation, StrKey, TransactionBuilder } from "@stellar/stellar-sdk";
import { TESTNET } from "@openanchor/shared";
import { Busy, ErrorBox, TopBar, TxLink } from "@/components/ui";
import { usdc } from "@/lib/format";
import { useWallet } from "@/lib/useWallet";

/** Plain USDC payment to any Stellar address. */
export default function Send() {
  const { wallet, deployment, balance, refreshBalance } = useWallet();
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [hash, setHash] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function go() {
    if (!wallet || !deployment) return;
    setBusy(true);
    setError(null);
    try {
      const h = new Horizon.Server(TESTNET.horizonUrl);
      const acc = await h.loadAccount(wallet.publicKey);
      const tx = new TransactionBuilder(acc, { fee: "1000", networkPassphrase: TESTNET.passphrase })
        .addOperation(Operation.payment({ destination: to.trim(), asset: new Asset(deployment.asset.code, deployment.asset.issuer), amount: Number(amount).toFixed(7) }))
        .setTimeout(60)
        .build();
      const { signedTxXdr } = await wallet.signer.signTransaction!(tx.toXDR(), { networkPassphrase: TESTNET.passphrase });
      const r = await h.submitTransaction(TransactionBuilder.fromXDR(signedTxXdr, TESTNET.passphrase));
      setHash(r.hash);
      refreshBalance();
    } catch (e) {
      const extras = (e as { response?: { data?: { extras?: { result_codes?: unknown } } } }).response?.data?.extras?.result_codes;
      setError(extras ? `Payment failed: ${JSON.stringify(extras)}` : (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const valid = StrKey.isValidEd25519PublicKey(to.trim()) && Number(amount) > 0 && Number(amount) <= Number(balance?.usdc ?? 0);
  return (
    <div className="phone">
      <div className="screen">
        <TopBar back="/app/home" title="Send USDC" sub={`Available ${usdc(balance?.usdc)} USDC`} />
        <input className="input" placeholder="Recipient G… address" value={to} onChange={(e) => setTo(e.target.value)} />
        <input className="input" inputMode="decimal" placeholder="Amount (USDC)" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <ErrorBox error={error} />
        {hash && <div className="note">Sent · <TxLink hash={hash} /></div>}
        <div className="spacer" />
        <button className="btn" disabled={!valid || busy} onClick={go}><Busy busy={busy}>Send</Busy></button>
      </div>
    </div>
  );
}
