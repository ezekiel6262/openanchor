"use client";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Suspense, useEffect, useRef, useState } from "react";
import { explainError } from "@openanchor/shared";
import { Icon } from "@/components/Icon";
import { Busy, ErrorBox, TopBar, TxLink } from "@/components/ui";
import { api } from "@/lib/api";
import { usdc } from "@/lib/format";

/**
 * The receiving side of the QR handshake. Opening the QR's link (any phone
 * camera does this) or typing the 6 digits shows the trade; "Release"
 * submits the funder's pre-signed release.
 */
function ScanInner() {
  const p = useSearchParams();
  const router = useRouter();
  const [code, setCode] = useState(p.get("code") ?? "");
  const [info, setInfo] = useState<{ tradeId: number; amount: string; status: string; redeemedTx?: string } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setInfo(null);
    if (/^\d{6}$/.test(code)) api.handshakeInfo(code).then(setInfo).catch((e) => setError(e.message));
  }, [code]);

  async function release() {
    setBusy(true);
    setError(null);
    try {
      setDone((await api.redeem(code)).hash);
    } catch (e) {
      setError(explainError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="phone">
      <div className="screen">
        <TopBar back="/app/home" title="Scan" />
        <Camera onCode={(v) => {
          if (v.startsWith("web+stellar:")) router.push(`/app/pay?uri=${encodeURIComponent(v)}`);
          else {
            const c = v.match(/[?&]code=(\d{6})/)?.[1] ?? (/^\d{6}$/.test(v) ? v : null);
            if (c) setCode(c);
            else setError("That QR isn't a release code or a Stellar payment request.");
          }
        }} />
        <Link className="small u center" href="/app/pay">Paying a shop? Paste its payment link</Link>
        <div className="card col center" style={{ alignItems: "center", gap: 14, padding: 24 }}>
          <div style={{ width: 64, height: 64, borderRadius: 20, background: "var(--accent)", display: "flex", alignItems: "center", justifyContent: "center" }}><Icon name="scan" size={30} /></div>
          <span className="small muted">Point your phone camera at the user&apos;s QR code, or type the 6 digits they read out.</span>
          <input className="input center big-num" style={{ fontSize: 30, letterSpacing: 8 }} inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} placeholder="000000" aria-label="Release code" />
        </div>
        {info && (
          <div className="card" style={{ padding: "4px 16px" }}>
            <div className="kv"><span className="k">Trade</span><span className="v">#{info.tradeId}</span></div>
            <div className="kv"><span className="k">Releases</span><span className="v">{usdc(info.amount)} USDC</span></div>
            <div className="kv"><span className="k">Status</span><span className="v">{info.status}</span></div>
          </div>
        )}
        <ErrorBox error={error} />
        {done || info?.redeemedTx ? (
          <div className="note"><Icon name="check" size={16} /> <span>Released on-chain: <TxLink hash={done ?? info?.redeemedTx} /></span></div>
        ) : null}
        <div className="spacer" />
        {done || info?.redeemedTx ? (
          <button className="btn" onClick={() => router.push(`/app/trade/${info?.tradeId}`)}>View trade</button>
        ) : (
          <button className="btn" disabled={!info || busy} onClick={release}><Busy busy={busy}>Release {info ? `${usdc(info.amount)} USDC` : ""}</Busy></button>
        )}
      </div>
    </div>
  );
}

/**
 * The phone camera, read with the browser's built-in QR decoder
 * (BarcodeDetector, e.g. Chrome on Android). Hidden where there is none:
 * the phone's own camera app opens release-code links just as well.
 */
function Camera({ onCode }: { onCode: (value: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [on, setOn] = useState(false);
  const [supported, setSupported] = useState(false);
  const cb = useRef(onCode);
  cb.current = onCode;
  useEffect(() => setSupported(typeof window !== "undefined" && "BarcodeDetector" in window && !!navigator.mediaDevices), []);
  useEffect(() => {
    if (!on) return;
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    (async () => {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      if (!video.current) return;
      video.current.srcObject = stream;
      await video.current.play();
      const Detector = (window as unknown as { BarcodeDetector: new (o: object) => { detect: (v: HTMLVideoElement) => Promise<{ rawValue: string }[]> } }).BarcodeDetector;
      const d = new Detector({ formats: ["qr_code"] });
      timer = setInterval(async () => {
        const hit = video.current && (await d.detect(video.current).catch(() => []))[0];
        if (hit?.rawValue) {
          setOn(false);
          cb.current(hit.rawValue);
        }
      }, 300);
    })().catch(() => setOn(false));
    return () => {
      if (timer) clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [on]);
  if (!supported) return null;
  return on ? (
    <div className="card" style={{ padding: 0, overflow: "hidden", borderRadius: 22 }}>
      <video ref={video} muted playsInline style={{ width: "100%", aspectRatio: "1", objectFit: "cover", display: "block" }} />
    </div>
  ) : (
    <button className="btn accent" onClick={() => setOn(true)}><Icon name="scan" size={18} /> Scan a QR code</button>
  );
}

export default function Scan() {
  return <Suspense><ScanInner /></Suspense>;
}
