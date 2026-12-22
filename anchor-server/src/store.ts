/**
 * Small document store for the off-chain state an anchor needs: SEP-24
 * transactions, SEP-38 quotes, handshake codes, dispute evidence and ratings.
 * Everything that moves money lives on-chain instead.
 *
 * Two backends:
 *  - a JSON file in DATA_DIR (local and Docker: one long-running process);
 *  - Vercel Blob (serverless: many short-lived instances). The document is
 *    read with ETags and written with `ifMatch`; if another instance wrote
 *    first, we re-read and merge record by record, so no write is lost.
 *
 * Handlers keep mutating `db` in place and calling `save()`. `syncStore()`
 * pulls other instances' changes in and pushes ours out.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { config } from "./config.ts";

/** A point-of-sale charge: a signed SEP-7 request for USDC, paid straight to the merchant. */
export interface Charge {
  id: string;
  merchant: string;
  merchantName: string;
  /** Price as the merchant typed it, in local currency. */
  local: string;
  currency: string;
  /** USDC to pay, at the live mid-market rate when the charge was made. */
  amount: string;
  rate: number;
  note?: string;
  memo: string;
  uri: string;
  createdAt: number;
  expiresAt: number;
  status: "pending" | "paid";
  paidTx?: string;
  payer?: string;
  paidAt?: number;
}

export interface Sep24Tx {
  id: string;
  /** Set by the one instance that opens this withdrawal's escrow (see `claim`). */
  openClaim?: string;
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
  /** Deposit: when the user said they handed over the cash. */
  paidAt?: string;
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

export interface FxRates {
  /** Local currency per 1 USD. */
  rates: Record<string, number>;
  /** When the feed published these rates (ISO). */
  asOf: string;
  /** When we fetched them (ms). */
  fetchedAt: number;
  source: string;
}

export interface Evidence {
  hash: string;
  tradeId: number;
  party: string;
  text?: string;
  fileName?: string;
  /** Inline only in old records; new files live in `files` under the hash. */
  fileDataUrl?: string;
  hasFile?: boolean;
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
  /** Cash points (shop, kiosk, stall) by agent address, set by the agent over SEP-10. */
  cashPoints: Record<string, import("@openanchor/shared").CashPoint>;
  charges: Record<string, Charge>;
  /** Latest live FX rates ("latest"), shared by all instances. */
  fx: Record<string, FxRates>;
  horizonCursor?: string;
}

const empty = (): Data => ({ sep24: {}, handshakes: {}, quotes: {}, evidence: {}, tradeMeta: {}, ratings: {}, cashPoints: {}, charges: {}, fx: {} });
const COLLECTIONS = Object.keys(empty()) as (keyof Omit<Data, "horizonCursor">)[];

// ----- backends -----

interface Backend {
  name: string;
  /** null data = no document yet. `notModified` when the etag still matches. */
  read(etag?: string): Promise<{ data: Data | null; etag?: string; notModified?: boolean }>;
  /** Returns the new etag, or "conflict" if someone else wrote since `etag`. */
  write(data: Data, etag?: string): Promise<string | "conflict">;
  putFile(key: string, body: string): Promise<void>;
  getFile(key: string): Promise<string | undefined>;
}

function fileBackend(): Backend {
  const file = resolve(/*turbopackIgnore: true*/ config.dataDir, "store.json");
  const dir = resolve(/*turbopackIgnore: true*/ config.dataDir, "files");
  const atomic = (path: string, body: string) => {
    writeFileSync(path + ".tmp", body);
    renameSync(path + ".tmp", path);
  };
  return {
    name: "file",
    async read() {
      return { data: existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null, etag: "file" };
    },
    async write(data) {
      mkdirSync(config.dataDir, { recursive: true });
      atomic(file, JSON.stringify(data, null, 1));
      return "file";
    },
    async putFile(key, body) {
      mkdirSync(dir, { recursive: true });
      atomic(resolve(/*turbopackIgnore: true*/ dir, key.replace(/[^a-zA-Z0-9_-]/g, "_")), body);
    },
    async getFile(key) {
      const p = resolve(/*turbopackIgnore: true*/ dir, key.replace(/[^a-zA-Z0-9_-]/g, "_"));
      return existsSync(p) ? readFileSync(p, "utf8") : undefined;
    },
  };
}

function blobBackend(): Backend {
  const PATH = `${config.blobPrefix}/store.json`;
  const sdk = import("@vercel/blob");
  const strong = (tag?: string) => tag?.replace(/^W\//, "");
  const text = async (stream: ReadableStream | null) => (stream ? new Response(stream).text() : "");
  // A read-write token if there is one; otherwise Vercel's OIDC token for the connected store.
  const auth = () =>
    config.blobToken ? { token: config.blobToken } : { oidcToken: blobAuth.oidcToken, storeId: config.blobStoreId };
  return {
    name: "blob",
    async read(etag) {
      const { get } = await sdk;
      // Uncompressed: a gzipped response can carry a weak ETag, which `ifMatch` never matches.
      const r = await get(PATH, { access: "private", useCache: false, ifNoneMatch: etag, headers: { "accept-encoding": "identity" }, ...auth() });
      if (!r) return { data: null };
      if (r.statusCode === 304) return { data: null, etag, notModified: true };
      return { data: JSON.parse(await text(r.stream)), etag: strong(r.blob.etag) };
    },
    async write(data, etag) {
      const { put, BlobPreconditionFailedError } = await sdk;
      try {
        const r = await put(PATH, JSON.stringify(data), {
          access: "private",
          allowOverwrite: true,
          addRandomSuffix: false,
          contentType: "application/json",
          cacheControlMaxAge: 60,
          ...(etag ? { ifMatch: etag } : {}),
          ...auth(),
        });
        return strong(r.etag) ?? r.etag;
      } catch (e) {
        if (e instanceof BlobPreconditionFailedError) {
          console.warn(`store: write conflict (ifMatch ${etag?.slice(0, 12)})`);
          return "conflict";
        }
        throw e;
      }
    },
    async putFile(key, body) {
      const { put } = await sdk;
      await put(`${config.blobPrefix}/files/${key}`, body, { access: "private", allowOverwrite: true, addRandomSuffix: false, contentType: "text/plain", ...auth() });
    },
    async getFile(key) {
      const { get } = await sdk;
      const r = await get(`${config.blobPrefix}/files/${key}`, { access: "private", ...auth() });
      return r?.statusCode === 200 ? text(r.stream) : undefined;
    },
  };
}

/**
 * On Vercel a connected Blob store authenticates with the function's OIDC token,
 * which is only visible in the incoming request. The route handler drops it here.
 */
export const blobAuth: { oidcToken?: string } = {};

export const backend: Backend = config.blobToken || config.blobStoreId ? blobBackend() : fileBackend();

// ----- the document and its sync -----

export const db: Data = empty();

type Flat = Map<string, string>;
/** One entry per record ("sep24/<id>") plus the scalar cursor. */
function flatten(d: Data): Flat {
  const out: Flat = new Map();
  for (const c of COLLECTIONS) for (const [id, v] of Object.entries(d[c] ?? {})) out.set(`${c}/${id}`, JSON.stringify(v));
  if (d.horizonCursor !== undefined) out.set("horizonCursor", JSON.stringify(d.horizonCursor));
  return out;
}

function unflatten(f: Flat): Data {
  const d = empty();
  for (const [k, v] of f) {
    if (k === "horizonCursor") d.horizonCursor = JSON.parse(v);
    else {
      const i = k.indexOf("/");
      (d[k.slice(0, i) as keyof Omit<Data, "horizonCursor">] as Record<string, unknown>)[k.slice(i + 1)] = JSON.parse(v);
    }
  }
  return d;
}

/** Replace `target`'s contents with `src` while keeping the object identity, so handlers' references stay live. */
function replaceInPlace(target: Record<string, unknown>, src: Record<string, unknown>) {
  for (const k of Object.keys(target)) if (!(k in src)) delete target[k];
  Object.assign(target, src);
}

let base: Flat = new Map();
let etag: string | undefined;
let lastRead = 0;
let loaded = false;
let chain: Promise<unknown> = Promise.resolve();

/** Records whose local value differs from what we last read or wrote. */
function dirtyKeys(now: Flat): Set<string> {
  const out = new Set<string>();
  for (const [k, v] of now) if (base.get(k) !== v) out.add(k);
  for (const k of base.keys()) if (!now.has(k)) out.add(k);
  return out;
}

/**
 * Bring `db` up to date with the backend and push local changes.
 * Reads at most once per `maxAgeMs` unless there is something to write.
 */
export function syncStore(maxAgeMs = 0): Promise<void> {
  const run = chain.then(() => doSync(maxAgeMs));
  chain = run.catch(() => undefined);
  return run;
}

async function doSync(maxAgeMs: number) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const atStart = flatten(db);
    const dirty = dirtyKeys(atStart);
    if (loaded && !dirty.size && Date.now() - lastRead < maxAgeMs) return;

    const r = await backend.read(loaded ? etag : undefined);
    lastRead = Date.now();
    let remote: Flat;
    if (r.notModified) remote = base;
    else {
      remote = flatten({ ...empty(), ...(r.data ?? {}) });
      etag = r.etag;
    }

    // Our changes win for the records we touched; everything else comes from the backend.
    const merged: Flat = new Map(remote);
    for (const k of dirty) {
      if (atStart.has(k)) merged.set(k, atStart.get(k)!);
      else merged.delete(k);
    }

    if (dirty.size || !r.data && !loaded && atStart.size) {
      const next = await backend.write(unflatten(merged), loaded || r.data ? etag : undefined);
      if (next === "conflict") continue;
      etag = next;
    }
    adopt(merged, atStart);
    base = merged;
    loaded = true;
    return;
  }
  throw new Error("store: too many write conflicts");
}

/** Load `merged` into `db`, except records a handler changed while we were syncing. */
function adopt(merged: Flat, atStart: Flat) {
  const now = flatten(db);
  const changedMeanwhile = (k: string) => now.get(k) !== atStart.get(k);
  const next = unflatten(merged);
  for (const c of COLLECTIONS) {
    const target = db[c] as Record<string, Record<string, unknown>>;
    const src = next[c] as Record<string, Record<string, unknown>>;
    for (const id of Object.keys(target)) if (!(id in src) && !changedMeanwhile(`${c}/${id}`)) delete target[id];
    for (const [id, v] of Object.entries(src)) {
      if (changedMeanwhile(`${c}/${id}`)) continue;
      if (target[id] && typeof target[id] === "object" && !Array.isArray(target[id])) replaceInPlace(target[id], v);
      else target[id] = v;
    }
  }
  if (!changedMeanwhile("horizonCursor")) db.horizonCursor = next.horizonCursor;
}

const INSTANCE = Math.random().toString(36).slice(2, 10);

/**
 * Claim a one-time job on a record (e.g. "open the escrow for this payment")
 * so that only one instance does it. The claim is written with `ifMatch`
 * against the latest document: of two instances racing, exactly one write
 * lands. A claim older than `staleMs` (its owner died mid-job) can be taken over.
 */
export function claim(collection: (typeof COLLECTIONS)[number], id: string, field: string, staleMs = 180_000): Promise<boolean> {
  const run = chain.then(async () => {
    for (let attempt = 0; attempt < 6; attempt++) {
      await doSync(0);
      const rec = (db[collection] as Record<string, Record<string, unknown>>)[id];
      if (!rec) return false;
      const held = rec[field] as string | undefined;
      if (held && Date.now() - Number(held.split(":")[1] ?? 0) < staleMs) return false;
      rec[field] = `${INSTANCE}:${Date.now()}`;
      const mine = flatten(db);
      const next = await backend.write(unflatten(mine), etag);
      if (next !== "conflict") {
        etag = next;
        base = mine;
        return true;
      }
      // Someone wrote first: drop our claim and look again.
      if (held === undefined) delete rec[field];
      else rec[field] = held;
    }
    return false;
  });
  chain = run.catch(() => undefined);
  return run;
}

let pending: NodeJS.Timeout | undefined;
/** Mark the store changed. The long-running server writes shortly after; serverless requests flush before replying. */
export function save() {
  if (pending) return;
  pending = setTimeout(() => {
    pending = undefined;
    syncStore(Infinity).catch((e) => console.warn("store:", e.message));
  }, 50);
}

/** Large evidence files live beside the document, not inside it. */
export const files = {
  put: (key: string, body: string) => backend.putFile(key, body),
  get: (key: string) => backend.getFile(key),
};

export function tradeMeta(id: number) {
  return (db.tradeMeta[String(id)] ??= {});
}

export function recordTradeTx(id: number, label: string, hash: string) {
  const m = tradeMeta(id);
  (m.txs ??= {})[label] = hash;
  save();
}
