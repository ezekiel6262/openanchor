"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { explorerTx } from "@openanchor/shared";
import { Icon } from "./Icon";
import { short } from "@/lib/format";

export function TopBar({ title, sub, back, action, onBack }: {
  title?: React.ReactNode;
  sub?: React.ReactNode;
  back?: string | true;
  action?: React.ReactNode;
  onBack?: () => void;
}) {
  const router = useRouter();
  return (
    <div className="topbar">
      {back ? (
        <button
          className="icon-btn"
          aria-label="Back"
          onClick={() => (onBack ? onBack() : typeof back === "string" ? router.push(back) : router.back())}
        >
          <Icon name="back" />
        </button>
      ) : (
        <span className="icon-btn ghost" />
      )}
      <div className="title">
        {title && <b>{title}</b>}
        {sub && <small>{sub}</small>}
      </div>
      {action ?? <span className="icon-btn ghost" />}
    </div>
  );
}

export function BottomNav() {
  const p = usePathname();
  const items = [
    { href: "/app/home", label: "Home", icon: "home" },
    { href: "/app/agents", label: "Agents", icon: "users" },
    { href: "/app/activity", label: "Activity", icon: "activity" },
    { href: "/app/agent", label: "Agent mode", icon: "agent" },
  ];
  return (
    <nav className="bottom-nav">
      {items.map((i) => (
        <Link key={i.href} href={i.href} className={p.startsWith(i.href) ? "on" : ""}>
          <Icon name={i.icon} size={22} />
          {i.label}
        </Link>
      ))}
    </nav>
  );
}

export function TxLink({ hash, label }: { hash?: string; label?: string }) {
  if (!hash) return <span className="muted">—</span>;
  return (
    <a className="hash" href={explorerTx(hash)} target="_blank" rel="noreferrer">
      {label ?? short(hash, 4)}
    </a>
  );
}

export function ErrorBox({ error }: { error?: string | null }) {
  if (!error) return null;
  return <div className="err" role="alert">{error}</div>;
}

export function Spinner() {
  return <span className="spin" aria-label="Loading" />;
}

export function Busy({ busy, children }: { busy: boolean; children: React.ReactNode }) {
  return <>{busy ? <><Spinner /> Working…</> : children}</>;
}

export function Toast({ msg, onDone }: { msg: string | null; onDone: () => void }) {
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(onDone, 3500);
    return () => clearTimeout(t);
  }, [msg, onDone]);
  return msg ? <div className="toast">{msg}</div> : null;
}

export function Logo({ size = 40 }: { size?: number }) {
  return (
    <div style={{ width: size, height: size, borderRadius: size * 0.3, background: "var(--ink)", display: "flex", alignItems: "center", justifyContent: "center", flex: "none" }}>
      <Icon name="anchor" size={size * 0.55} color="var(--accent)" />
    </div>
  );
}

/** Seconds left until a unix timestamp, ticking every second. */
export function useCountdown(until?: number) {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    const i = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(i);
  }, []);
  return until ? Math.max(0, until - now) : 0;
}

/** Poll a loader every `ms` while mounted. */
export function usePoll<T>(load: () => Promise<T>, ms: number, deps: unknown[]) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let alive = true;
    const run = () =>
      load()
        .then((d) => alive && (setData(d), setError(undefined)))
        .catch((e) => alive && setError(e.message));
    run();
    const i = setInterval(run, ms);
    return () => {
      alive = false;
      clearInterval(i);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { data, error, setData };
}
