"use client";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { quote, REFERENCE_RATES, type MethodKey } from "@openanchor/shared";
import { TopBar } from "@/components/ui";
import { local, usdc } from "@/lib/format";
import { useWallet } from "@/lib/useWallet";

const METHODS: { key: MethodKey; label: string }[] = [
  { key: "bank", label: "Bank" },
  { key: "mobile_money", label: "Mobile money" },
  { key: "cash", label: "Cash meetup" },
];

function CashInner() {
  const router = useRouter();
  const params = useSearchParams();
  const { balance } = useWallet();
  const [kind, setKind] = useState<"out" | "in">(params.get("kind") === "in" ? "in" : "out");
  const [amount, setAmount] = useState(params.get("amount") ?? "200");
  const [currency, setCurrency] = useState(params.get("currency") ?? "NGN");
  const [method, setMethod] = useState<MethodKey>((params.get("method") as MethodKey) ?? "bank");
  useEffect(() => {
    const saved = localStorage.getItem("oa.currency");
    if (saved && REFERENCE_RATES[saved] && !params.get("currency")) setCurrency(saved);
  }, [params]);

  const n = Number(amount || 0);
  // Typical agent spread for the estimate; the exact quote comes from the agent you pick.
  const q = n > 0 ? quote(kind === "out" ? "cash_out" : "cash_in", n.toFixed(7), currency, 60) : null;
  const available = Number(balance?.usdc ?? 0);
  const over = kind === "out" && n > available;

  const press = (k: string) => {
    setAmount((a) => {
      if (k === "←") return a.slice(0, -1);
      if (k === "." && a.includes(".")) return a;
      if (a.includes(".") && a.split(".")[1].length >= 2) return a;
      const next = a === "0" && k !== "." ? k : a + k;
      return next.length > 8 ? a : next;
    });
  };

  return (
    <div className="phone">
      <div className="screen">
        <TopBar back="/app/home" title={kind === "out" ? "Cash out" : "Cash in"} />
        <div className="segment">
          <button className={kind === "in" ? "on" : ""} onClick={() => setKind("in")}>Cash in</button>
          <button className={kind === "out" ? "on" : ""} onClick={() => setKind("out")}>Cash out</button>
        </div>
        <div className="col center" style={{ alignItems: "center", gap: 8 }}>
          <span className="muted small" style={{ fontSize: 14 }}>{kind === "out" ? "You send" : "You get"}</span>
          <div className="row" style={{ alignItems: "baseline", gap: 8 }}>
            <span className="big-num" style={{ fontSize: 60 }}>{amount || "0"}</span>
            <span className="muted b">USDC</span>
          </div>
          <span className="small" style={{ color: over ? "var(--danger)" : "var(--muted)" }}>
            {kind === "out" ? `Available ${usdc(available)} USDC` : "Delivered to your Stellar wallet"}
          </span>
        </div>
        <div className="card yellow row between" style={{ padding: "16px 18px", borderRadius: 20 }}>
          <div className="col" style={{ minWidth: 0 }}>
            <span className="small b" style={{ color: "var(--ink-2)" }}>{kind === "out" ? "You receive about" : "You pay about"}</span>
            <span className="big-num" style={{ fontSize: 24 }}>{q ? local(q.local, currency) : "—"}</span>
          </div>
          <select
            aria-label="Currency"
            value={currency}
            onChange={(e) => {
              setCurrency(e.target.value);
              localStorage.setItem("oa.currency", e.target.value);
            }}
            style={{ background: "var(--ink)", color: "#fff", border: "none", borderRadius: 12, padding: "10px 12px", fontWeight: 600, flex: "none" }}
          >
            {Object.entries(REFERENCE_RATES).map(([c, v]) => (
              <option key={c} value={c} title={v.name}>{c}</option>
            ))}
          </select>
        </div>
        <div className="col" style={{ gap: 10 }}>
          <span className="b small" style={{ fontSize: 14 }}>{kind === "out" ? "Payout method" : "Pay with"}</span>
          <div className="pill-tabs">
            {METHODS.map((m) => (
              <button key={m.key} className={`pill ${method === m.key ? "on" : ""}`} onClick={() => setMethod(m.key)}>{m.label}</button>
            ))}
          </div>
        </div>
        <div className="keypad">
          {["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "←"].map((k) => (
            <button key={k} onClick={() => press(k)} aria-label={k === "←" ? "Delete" : k}>{k}</button>
          ))}
        </div>
        <button
          className="btn"
          disabled={!(n >= 1) || over}
          onClick={() => router.push(`/app/agents?${new URLSearchParams({ amount: String(n), currency, method, kind })}`)}
        >
          {over ? "Not enough USDC" : "Find an agent"}
        </button>
      </div>
    </div>
  );
}

export default function Cash() {
  return <Suspense><CashInner /></Suspense>;
}
