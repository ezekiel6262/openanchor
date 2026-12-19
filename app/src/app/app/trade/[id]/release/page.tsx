"use client";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { explainError } from "@openanchor/shared";
import { Icon } from "@/components/Icon";
import { Busy, ErrorBox, Spinner, TopBar, useCountdown, usePoll } from "@/components/ui";
import { api } from "@/lib/api";
import { clock, usdc } from "@/lib/format";
import { makeReleaseCode } from "@/lib/trading";
import { useWallet } from "@/lib/useWallet";

/**
 * The QR handshake. This device signs `escrow.release(id)` as an auth entry
 * (no transaction, no fee) and shows a code for it. Whoever scans it submits
 * the release; it only works because this wallet signed it.
 */
export default function Release() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { wallet, deployment } = useWallet();
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [qr, setQr] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const started = useRef(false);
  const left = useCountdown(code ? Date.parse(code.expiresAt) / 1000 : undefined);
  const { data } = usePoll(() => api.trade(id), 2500, [id]);
  const t = data?.trade;

  async function sign() {
    if (!wallet || !deployment) return;
    setError(null);
    setCode(null);
    try {
      const c = await makeReleaseCode(deployment, wallet, Number(id));
      setCode(c);
      setQr(await QRCode.toDataURL(`${location.origin}/app/scan?code=${c.code}`, { margin: 0, width: 520, color: { dark: "#111111", light: "#ffffff" } }));
    } catch (e) {
      setError(explainError(e));
    }
  }

  useEffect(() => {
    if (wallet && deployment && !started.current) {
      started.current = true;
      sign();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wallet, deployment]);

  useEffect(() => {
    if (t?.status === "released") router.replace(`/app/trade/${id}/receipt`);
  }, [t?.status, id, router]);

  /** What the agent's scanner does: submit the signed release. */
  async function agentScan() {
    if (!code) return;
    setScanning(true);
    setError(null);
    try {
      await api.redeem(code.code);
      router.replace(`/app/trade/${id}/receipt`);
    } catch (e) {
      setError(explainError(e));
      setScanning(false);
    }
  }

  const expired = code && left <= 0;
  return (
    <div className="phone yellow">
      <div className="screen">
        <TopBar back={`/app/trade/${id}`} title="Release code" />
        <div className="col center" style={{ gap: 8, padding: "0 8px" }}>
          <h1 style={{ fontSize: 28 }}>Count the money first</h1>
          <p style={{ margin: 0, fontSize: 14, lineHeight: 1.5, color: "var(--ink-2)" }}>
            Show this code only after the cash or transfer is in your hands. Scanning it releases the {usdc(t?.amount)} USDC to your agent.
          </p>
        </div>
        <div className="card col" style={{ alignItems: "center", gap: 16, borderRadius: 26, padding: 24, border: "none" }}>
          {code && !expired ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={qr} alt={`Release code ${code.code}`} style={{ width: "100%", maxWidth: 260, aspectRatio: "1", imageRendering: "pixelated" }} />
          ) : (
            <div style={{ width: 260, height: 260, display: "flex", alignItems: "center", justifyContent: "center" }}>
              {expired ? <button className="btn small" onClick={sign}>Code expired · sign a new one</button> : <Spinner />}
            </div>
          )}
          <div className="row small b" style={{ gap: 6 }}>
            <Icon name="shield" size={16} color="var(--ok)" /> {code ? `Signed with your ${wallet?.kind === "freighter" ? "wallet" : "passkey"}` : "Signing on this device…"}
          </div>
          <div className="digits">{(code?.code ?? "······").split("").map((d, i) => <span key={i}>{d}</span>)}</div>
          <div className="small muted center">Can&apos;t scan? Read out the 6 digits. Expires in {clock(left)}</div>
        </div>
        <ErrorBox error={error} />
        <div className="spacer" />
        <button className="btn" disabled={!code || !!expired || scanning} onClick={agentScan}>
          <Busy busy={scanning}>Agent scanned · continue</Busy>
        </button>
        <div className="tiny center" style={{ color: "var(--ink-2)" }}>Seeded demo agents have no phone to scan with, so this button submits the code for them, exactly as their scanner would.</div>
        <Link href={`/app/trade/${id}/dispute`} className="link u">I didn&apos;t get the full amount</Link>
      </div>
    </div>
  );
}
