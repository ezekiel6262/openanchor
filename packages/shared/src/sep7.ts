/**
 * SEP-7 payment requests (web+stellar:pay?...). The anchor signs each request
 * with the key published as URI_REQUEST_SIGNING_KEY in its stellar.toml, so a
 * wallet can check that a charge really comes from origin_domain.
 *
 * Signed payload (SEP-7 "Request signing"): 35 zero bytes, then 0x04, then
 * "stellar.sep.7 - URI Scheme" + the URI without its signature parameter.
 */
import { Buffer } from "buffer";
import { Keypair } from "@stellar/stellar-sdk";

export const SEP7_PREFIX = "web+stellar:";
const SIGN_PREFIX = "stellar.sep.7 - URI Scheme";

export interface PayRequest {
  destination: string;
  amount?: string;
  assetCode?: string;
  assetIssuer?: string;
  memo?: string;
  memoType?: string;
  msg?: string;
  originDomain?: string;
  signature?: string;
}

function payload(uri: string): Uint8Array {
  const head = new Uint8Array(36);
  head[35] = 4;
  const body = new TextEncoder().encode(SIGN_PREFIX + uri);
  const out = new Uint8Array(head.length + body.length);
  out.set(head);
  out.set(body, head.length);
  return out;
}

const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Build a pay URI; signs it when a key is given (origin_domain is then required). */
export function payUri(r: PayRequest, signer?: Keypair): string {
  const q = new URLSearchParams();
  q.set("destination", r.destination);
  if (r.amount) q.set("amount", r.amount);
  if (r.assetCode) q.set("asset_code", r.assetCode);
  if (r.assetIssuer) q.set("asset_issuer", r.assetIssuer);
  if (r.memo) q.set("memo", r.memo);
  if (r.memoType) q.set("memo_type", r.memoType);
  if (r.msg) q.set("msg", r.msg);
  if (r.originDomain) q.set("origin_domain", r.originDomain);
  const uri = `${SEP7_PREFIX}pay?${q.toString()}`;
  if (!signer) return uri;
  if (!r.originDomain) throw new Error("origin_domain is required to sign a SEP-7 request");
  const sig = b64(new Uint8Array(signer.sign(Buffer.from(payload(uri)))));
  return `${uri}&signature=${encodeURIComponent(sig)}`;
}

/** Parse a pay URI. Throws on anything that isn't a SEP-7 pay request. */
export function parsePayUri(uri: string): PayRequest & { unsigned: string } {
  const s = uri.trim();
  if (!s.startsWith(`${SEP7_PREFIX}pay?`)) throw new Error("Not a Stellar payment request");
  const q = new URLSearchParams(s.slice(`${SEP7_PREFIX}pay?`.length));
  const destination = q.get("destination");
  if (!destination) throw new Error("Payment request has no destination");
  // The signature covers the URI exactly as written, minus its own parameter (always last).
  const i = s.indexOf("&signature=");
  return {
    destination,
    amount: q.get("amount") ?? undefined,
    assetCode: q.get("asset_code") ?? undefined,
    assetIssuer: q.get("asset_issuer") ?? undefined,
    memo: q.get("memo") ?? undefined,
    memoType: q.get("memo_type") ?? undefined,
    msg: q.get("msg") ?? undefined,
    originDomain: q.get("origin_domain") ?? undefined,
    signature: q.get("signature") ?? undefined,
    unsigned: i >= 0 ? s.slice(0, i) : s,
  };
}

/** Check a parsed request's signature against a URI_REQUEST_SIGNING_KEY. */
export function verifyPayUri(r: ReturnType<typeof parsePayUri>, signingKey: string): boolean {
  if (!r.signature) return false;
  try {
    return Keypair.fromPublicKey(signingKey).verify(Buffer.from(payload(r.unsigned)), Buffer.from(unb64(r.signature)));
  } catch {
    return false;
  }
}
