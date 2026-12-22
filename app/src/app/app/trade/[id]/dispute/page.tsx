"use client";
import { useParams, useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Buffer } from "buffer";
import { AGENT_REASONS, DISPUTE_REASONS, USER_REASONS, explainError, send } from "@openanchor/shared";
import { Icon } from "@/components/Icon";
import { Busy, ErrorBox, Spinner, TopBar, usePoll } from "@/components/ui";
import { api } from "@/lib/api";
import { usdc } from "@/lib/format";
import { useWallet } from "@/lib/useWallet";

export default function Dispute() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { wallet, chain } = useWallet();
  const { data } = usePoll(() => api.trade(id), 6000, [id]);
  const [reason, setReason] = useState(0);
  const [text, setText] = useState("");
  const [file, setFile] = useState<{ name: string; dataUrl: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const t = data?.trade;
  if (!t) return <div className="phone"><div className="screen"><TopBar back /><div className="center"><Spinner /></div></div></div>;
  const already = t.status === "disputed";
  const isAgent = wallet?.publicKey === t.agent;
  const choices = isAgent ? AGENT_REASONS : USER_REASONS;
  const chosen = choices.includes(reason) ? reason : choices[0];

  function pick(f?: File) {
    if (!f) return;
    if (f.size > 1_000_000) return setError("Max 1 MB on testnet");
    const r = new FileReader();
    r.onload = () => setFile({ name: f.name, dataUrl: String(r.result) });
    r.readAsDataURL(f);
  }

  async function submit() {
    if (!wallet) return;
    setBusy(true);
    setError(null);
    try {
      // The file stays off-chain; its hash goes on-chain so it can't be swapped later.
      const { hash } = await api.evidence({ tradeId: t!.id, party: wallet.publicKey, text: `${DISPUTE_REASONS[chosen]}. ${text}`, fileName: file?.name, fileDataUrl: file?.dataUrl });
      const c = await chain();
      const h = Buffer.from(hash, "hex");
      const r = already
        ? await send(await c.disputes.submit_evidence({ trade_id: BigInt(t!.id), party: wallet.publicKey, hash: h }))
        : await send(await c.disputes.open_dispute({ trade_id: BigInt(t!.id), opener: wallet.publicKey, reason: chosen, evidence_hash: h }));
      await api.refreshTrade(t!.id, already ? "evidence" : "dispute", r.hash);
      router.replace(`/app/trade/${t!.id}`);
    } catch (e) {
      setError(explainError(e));
      setBusy(false);
    }
  }

  return (
    <div className="phone">
      <div className="screen">
        <TopBar back={`/app/trade/${id}`} title={already ? "Add evidence" : "Open a dispute"} />
        <div className="card dark col" style={{ gap: 12 }}>
          <span className="row b" style={{ color: "var(--accent)", gap: 6 }}><Icon name="shield" size={16} color="var(--accent)" /> {isAgent ? "Let the arbiter decide" : "You're fully covered"}</span>
          <div className="row between">
            <div className="col"><span className="small" style={{ color: "#bdbdbd" }}>Your trade</span><span className="big-num" style={{ fontSize: 22 }}>{usdc(t.amount)} USDC</span></div>
            <div className="col" style={{ alignItems: "flex-end" }}><span className="small" style={{ color: "#bdbdbd" }}>Agent&apos;s bond</span><span className="big-num" style={{ fontSize: 22 }}>{usdc(t.agentBond, 0)} USDC</span></div>
          </div>
          <span className="small" style={{ color: "#cfcfcf", lineHeight: 1.5 }}>
            {isAgent
              ? `The USDC stays frozen in escrow. Add your proof of payment: if you win, it's released to you and your bond is unlocked.`
              : `Your USDC stays frozen in escrow. If the agent loses, you get it back plus ${usdc(t.amount)} USDC slashed from their bond.`}
          </span>
        </div>
        {!already && (
          <div className="col" style={{ gap: 10 }}>
            <span className="section-title">What happened?</span>
            {choices.map((i) => (
              <button key={i} className={`radio ${chosen === i ? "on" : ""}`} onClick={() => setReason(i)}><i />{DISPUTE_REASONS[i]}</button>
            ))}
          </div>
        )}
        <div className="col" style={{ gap: 10 }}>
          <span className="section-title">Add evidence</span>
          <textarea className="input" placeholder="Tell us what you received, and when." value={text} onChange={(e) => setText(e.target.value)} />
          <input ref={input} type="file" accept="image/*,application/pdf" hidden onChange={(e) => pick(e.target.files?.[0])} />
          <button className="dashed row" style={{ justifyContent: "center", gap: 8 }} onClick={() => input.current?.click()}>
            <Icon name="upload" size={18} /> {file ? file.name : "Upload a screenshot or receipt"}
          </button>
          <span className="tiny muted">Files stay off-chain. A sha256 hash of your statement and file is written to the disputes contract.</span>
        </div>
        <ErrorBox error={error} />
        <div className="spacer" />
        <button className="btn danger" disabled={busy} onClick={submit}><Busy busy={busy}>{already ? "Submit evidence" : "Submit dispute"}</Busy></button>
      </div>
    </div>
  );
}
