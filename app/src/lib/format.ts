import { formatLocal, formatUsdc, toUnits } from "@openanchor/shared";

export const usdc = (v: string | number | undefined, digits = 2) => (v === undefined ? "—" : formatUsdc(toUnits(Number(v).toFixed(7)), digits));
export const local = (v: string | undefined, currency?: string) => (v && currency ? formatLocal(v, currency) : "—");
export const short = (a?: string, n = 4) => (a ? `${a.slice(0, n)}…${a.slice(-n)}` : "");
export const tradeRef = (id: number) => `#A-${String(4470 + id)}`;
export function clock(secs: number) {
  const s = Math.max(0, Math.floor(secs));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}
export function ago(ts: number) {
  const d = Date.now() / 1000 - ts;
  if (d < 60) return "just now";
  if (d < 3600) return `${Math.floor(d / 60)} min ago`;
  if (d < 86400) return `${Math.floor(d / 3600)} h ago`;
  return new Date(ts * 1000).toLocaleDateString();
}

/** A short way to call an agent in a sentence: "Zek's Kiosk" → "Zek", "Ravi Kumar" → "Ravi". */
export function shortName(name: string | undefined, fallback: string): string {
  const first = name?.trim().split(/\s+/)[0];
  return first ? first.replace(/['’]s$/i, "") : fallback;
}
