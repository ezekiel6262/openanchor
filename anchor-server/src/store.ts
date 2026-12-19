/**
 * Small JSON-file store for the off-chain state an anchor needs: SEP-24
 * transactions, SEP-38 quotes, handshake codes, dispute evidence files and
 * agent profile edits. Everything that moves money lives on-chain instead.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { config } from "./config.ts";

export interface Sep24Tx {
  id: string;
  kind: "deposit" | "withdrawal";
  status: string;
  account: string;
  memo?: string;
  amount?: string;
  currency?: string;
  method?: string;
  agent?: string;
  localAmount?: string;
  fee?: string;
  tradeId?: number;
  stellarTxId?: string;
  openTxHash?: string;
  releaseTxHash?: string;
  refundTxHash?: string;
  message?: string;
  startedAt: string;
  updatedAt: string;
  completedAt?: string;
  payoutDetails?: string;
}

export interface Handshake {
  code: string;
  tradeId: number;
  authXdr: string[];
  validUntilLedger: number;
  createdAt: string;
  redeemedTx?: string;
}

export interface Quote {
  id: string;
  expiresAt: string;
  sellAsset: string;
  buyAsset: string;
  sellAmount: string;
  buyAmount: string;
  price: string;
  totalPrice: string;
  fee: { total: string; asset: string };
  agent?: string;
  context: string;
  account: string;
}

export interface Evidence {
  hash: string;
  tradeId: number;
  party: string;
  text?: string;
  fileName?: string;
  fileDataUrl?: string;
  at: string;
}

interface Data {
  sep24: Record<string, Sep24Tx>;
  handshakes: Record<string, Handshake>;
  quotes: Record<string, Quote>;
  evidence: Record<string, Evidence>;
  /** Per-trade off-chain details (local amount, currency, payout details). */
  tradeMeta: Record<string, { currency?: string; localAmount?: string; fee?: string; payoutDetails?: string; sep24Id?: string; txs?: Record<string, string> }>;
  ratings: Record<string, { tradeId: number; stars: number; by: string }[]>;
  horizonCursor?: string;
}

const file = resolve(config.dataDir, "store.json");
const empty: Data = { sep24: {}, handshakes: {}, quotes: {}, evidence: {}, tradeMeta: {}, ratings: {} };

function load(): Data {
  if (!existsSync(file)) return structuredClone(empty);
  return { ...structuredClone(empty), ...JSON.parse(readFileSync(file, "utf8")) };
}

export const db: Data = load();

let pending: NodeJS.Timeout | undefined;
/** Debounced atomic write. */
export function save() {
  if (pending) return;
  pending = setTimeout(() => {
    pending = undefined;
    mkdirSync(config.dataDir, { recursive: true });
    writeFileSync(file + ".tmp", JSON.stringify(db, null, 1));
    renameSync(file + ".tmp", file);
  }, 50);
}

export function tradeMeta(id: number) {
  return (db.tradeMeta[String(id)] ??= {});
}

export function recordTradeTx(id: number, label: string, hash: string) {
  const m = tradeMeta(id);
  (m.txs ??= {})[label] = hash;
  save();
}
