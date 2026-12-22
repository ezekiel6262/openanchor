"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Icon } from "@/components/Icon";
import { ErrorBox, Logo, Spinner } from "@/components/ui";
import { useWallet } from "@/lib/useWallet";
import type { Deployment } from "@openanchor/shared";
import {
  accountState,
  connectFreighter,
  createLocalWallet,
  createPasskeyWallet,
  friendbot,
  passkeysSupported,
  stored,
  swapXlmForUsdc,
  trustUsdc,
  unlock,
  type ActiveWallet,
} from "@/lib/wallet";

const STEPS = ["Create account on testnet (Friendbot)", "Add Circle USDC to the account", "Swap 1,000 XLM for USDC on the Stellar DEX"];
const ONBOARD_SWAP_XLM = "1000";

export default function Welcome() {
  const router = useRouter();
  const { wallet, locked, ready, getDeployment, setWallet } = useWallet();
  const [busy, setBusy] = useState<string | null>(null);
  const [step, setStep] = useState(-1);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");

  useEffect(() => {
    if (ready && wallet && step === -1) router.replace("/app/home");
  }, [ready, wallet, step, router]);

  /** Friendbot + USDC trustline + a DEX swap, so a brand-new wallet can trade right away. */
  async function onboard(w: ActiveWallet, deployment: Deployment) {
    const s = await accountState(w.publicKey, deployment);
    setStep(0);
    if (!s.exists) await friendbot(w.publicKey);
    setStep(1);
    if (!s.trusts) await trustUsdc(w, deployment);
    setStep(2);
    // Testnet XLM from Friendbot buys real Circle testnet USDC on the DEX. Skip quietly if there's no route.
    if (Number(s.usdc) < 50) await swapXlmForUsdc(w, deployment, ONBOARD_SWAP_XLM).catch(() => undefined);
    setStep(3);
    setWallet(w);
    router.replace("/app/home");
  }

  async function run(label: string, make: () => Promise<ActiveWallet> | ActiveWallet) {
    setError(null);
    setBusy(label);
    try {
      // Wait for the network config first, so a failure can't leave a half-made wallet behind.
      const deployment = await getDeployment();
      await onboard(await make(), deployment);
    } catch (e) {
      setError((e as Error).message);
      setStep(-1);
    } finally {
      setBusy(null);
    }
  }

  const existing = typeof window !== "undefined" ? stored() : null;

  return (
    <div className="phone">
      <div style={{ background: "var(--accent)", borderRadius: "0 0 28px 28px", padding: "22px 24px 30px" }}>
        <div className="row">
          <Logo size={36} />
          <div style={{ fontFamily: "var(--display)", fontWeight: 700, fontSize: 20 }}>OpenAnchor</div>
        </div>
        <Orbit />
      </div>
      <div className="screen">
        <h1 style={{ fontSize: 34, lineHeight: 1.05 }}>Cash in. Cash out. Anywhere.</h1>
        <p className="muted" style={{ margin: 0, fontSize: 15, lineHeight: 1.5 }}>
          Swap local money and USDC with a nearby agent. Every trade sits in escrow and is backed by the agent&apos;s locked bond.
        </p>
        <div className="pill-tabs">
          <span className="chip">Bonded agents</span>
          <span className="chip">On-chain escrow</span>
          <span className="chip">Refund guarantee</span>
        </div>
        <div className="spacer" />

        {step >= 0 ? (
          <div className="card col" style={{ gap: 12 }}>
            <div className="b">Setting up your testnet wallet</div>
            {STEPS.map((s, i) => (
              <div key={s} className="row small">
                {i < step ? <Icon name="check" size={16} /> : i === step ? <Spinner /> : <span style={{ width: 16 }} />}
                <span className={i > step ? "muted" : ""}>{s}</span>
              </div>
            ))}
          </div>
        ) : (
          <>
            <ErrorBox error={error} />
            {existing && locked ? (
              <button className="btn" disabled={!!busy} onClick={() => run("unlock", unlock)}>
                <Icon name="fingerprint" /> {busy === "unlock" ? "Unlocking…" : `Unlock ${existing.name || "wallet"} with passkey`}
              </button>
            ) : (
              <>
                <input className="input" placeholder="Your name (shown to agents)" value={name} onChange={(e) => setName(e.target.value)} />
                <button
                  className="btn"
                  disabled={!!busy || !ready}
                  onClick={() => run("passkey", () => (passkeysSupported() ? createPasskeyWallet(name.trim()) : createLocalWallet(name.trim())))}
                >
                  <Icon name="fingerprint" /> {busy === "passkey" ? "Creating…" : "Create wallet with passkey"}
                </button>
              </>
            )}
            <button className="btn secondary" disabled={!!busy} onClick={() => run("freighter", connectFreighter)}>
              {busy === "freighter" ? "Connecting…" : "Connect a Stellar wallet"}
            </button>
            {!existing && (
              <button className="link small muted" disabled={!!busy} onClick={() => run("local", () => createLocalWallet(name.trim()))}>
                No passkey? Use a browser wallet (key kept on this device)
              </button>
            )}
          </>
        )}
        <div className="center small muted">No seed phrase. Runs on Stellar testnet with Circle USDC.</div>
      </div>
    </div>
  );
}

function Orbit() {
  const chip = (label: string, initials: string, style: React.CSSProperties) => (
    <div style={{ position: "absolute", background: "#fff", borderRadius: 14, padding: "8px 12px", display: "flex", alignItems: "center", gap: 8, fontSize: 13, fontWeight: 600, boxShadow: "0 6px 18px rgba(0,0,0,.08)", ...style }}>
      <span className="avatar" style={{ width: 26, height: 26, fontSize: 11 }}>{initials}</span>
      {label}
    </div>
  );
  return (
    <div style={{ position: "relative", height: 230, marginTop: 8 }}>
      <div style={{ position: "absolute", inset: "10px 40px", border: "1.5px dashed rgba(17,17,17,.25)", borderRadius: "50%" }} />
      <div style={{ position: "absolute", inset: "55px 105px", border: "1.5px solid rgba(17,17,17,.2)", borderRadius: "50%" }} />
      <div style={{ position: "absolute", left: "50%", top: "50%", transform: "translate(-50%,-50%)" }}>
        <div style={{ width: 76, height: 76, borderRadius: 24, background: "var(--ink)", display: "flex", alignItems: "center", justifyContent: "center" }}>
          <Icon name="anchor" size={38} color="var(--accent)" />
        </div>
      </div>
      {chip("Bank transfer", "BT", { left: 10, top: 0 })}
      {chip("Cash meetup", "CM", { right: 0, top: 110 })}
      {chip("Mobile money", "MM", { left: 24, bottom: 6 })}
    </div>
  );
}
