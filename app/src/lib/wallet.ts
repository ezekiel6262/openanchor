"use client";
/**
 * Browser wallets.
 *
 * - Passkey wallet: a Stellar key generated on this device. When the browser
 *   supports the WebAuthn PRF extension, the key is encrypted with an AES key
 *   derived from the passkey, so it can't be read without a fingerprint or
 *   face check. Without PRF, the passkey still gates unlocking in the app.
 *   (Roadmap: a secp256r1 smart-wallet contract so the passkey itself signs.)
 * - Freighter: any Stellar wallet extension; it signs transactions and auth
 *   entries, and the key never touches this app.
 */
import { Asset, Horizon, Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { keypairSigner, TESTNET, type Deployment, type Signer } from "@openanchor/shared";

export type WalletKind = "passkey" | "local" | "freighter";

export interface StoredWallet {
  kind: WalletKind;
  publicKey: string;
  name: string;
  credentialId?: string;
  /** PRF-encrypted secret. */
  enc?: { iv: string; ct: string; salt: string };
  /** Only when PRF isn't available (or for the no-passkey test wallet). */
  secret?: string;
}

export interface ActiveWallet extends StoredWallet {
  signer: Signer;
  keypair?: Keypair;
}

const KEY = "oa.wallet";
const SESSION = "oa.session";
const b64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b as ArrayBuffer)));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n));

export function stored(): StoredWallet | null {
  if (typeof window === "undefined") return null;
  const s = localStorage.getItem(KEY);
  return s ? JSON.parse(s) : null;
}

export function forget() {
  localStorage.removeItem(KEY);
  sessionStorage.removeItem(SESSION);
}

export const passkeysSupported = () =>
  typeof window !== "undefined" && !!window.PublicKeyCredential && !!navigator.credentials;

async function aesFromPrf(prf: ArrayBuffer) {
  return crypto.subtle.importKey("raw", prf, "AES-GCM", false, ["encrypt", "decrypt"]);
}

function prfOutput(cred: PublicKeyCredential): ArrayBuffer | undefined {
  const ext = cred.getClientExtensionResults() as { prf?: { results?: { first?: ArrayBuffer } } };
  return ext.prf?.results?.first;
}

/** Create a passkey and a new Stellar key bound to it. */
export async function createPasskeyWallet(name: string): Promise<ActiveWallet> {
  const kp = Keypair.random();
  const salt = rand(32);
  const cred = (await navigator.credentials.create({
    publicKey: {
      rp: { name: "OpenAnchor", id: location.hostname },
      user: { id: rand(16), name: name || "OpenAnchor user", displayName: name || "OpenAnchor user" },
      challenge: rand(32),
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -257 },
      ],
      authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
      extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error("Passkey creation was cancelled");

  let prf = prfOutput(cred);
  if (!prf) {
    // Some authenticators only return PRF output on get(), not create().
    prf = await assertPasskey(b64(cred.rawId), salt).catch(() => undefined);
  }
  const w: StoredWallet = { kind: "passkey", publicKey: kp.publicKey(), name, credentialId: b64(cred.rawId) };
  if (prf) {
    const iv = rand(12);
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesFromPrf(prf), new TextEncoder().encode(kp.secret()));
    w.enc = { iv: b64(iv), ct: b64(ct), salt: b64(salt) };
  } else {
    w.secret = kp.secret();
  }
  localStorage.setItem(KEY, JSON.stringify(w));
  sessionStorage.setItem(SESSION, kp.secret());
  return activate(w, kp);
}

async function assertPasskey(credentialId: string, salt?: Uint8Array): Promise<ArrayBuffer | undefined> {
  const cred = (await navigator.credentials.get({
    publicKey: {
      challenge: rand(32),
      allowCredentials: [{ type: "public-key", id: unb64(credentialId) }],
      userVerification: "required",
      extensions: salt ? ({ prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs) : undefined,
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error("Passkey check was cancelled");
  return prfOutput(cred);
}

/** A plain device key with no passkey, for browsers without WebAuthn. */
export function createLocalWallet(name: string): ActiveWallet {
  const kp = Keypair.random();
  const w: StoredWallet = { kind: "local", publicKey: kp.publicKey(), name, secret: kp.secret() };
  localStorage.setItem(KEY, JSON.stringify(w));
  sessionStorage.setItem(SESSION, kp.secret());
  return activate(w, kp);
}

/** Restore this session's wallet without prompting, if already unlocked. */
export function resume(): ActiveWallet | null {
  const w = stored();
  if (!w) return null;
  if (w.kind === "freighter") return activate(w);
  const s = sessionStorage.getItem(SESSION) ?? (w.kind === "local" ? w.secret : undefined);
  return s ? activate(w, Keypair.fromSecret(s)) : null;
}

/** Unlock with the passkey. */
export async function unlock(): Promise<ActiveWallet> {
  const w = stored();
  if (!w) throw new Error("No wallet on this device");
  if (w.kind === "freighter") return activate(w);
  if (w.kind === "local") return activate(w, Keypair.fromSecret(w.secret!));
  const prf = await assertPasskey(w.credentialId!, w.enc ? unb64(w.enc.salt) : undefined);
  let secret = w.secret;
  if (w.enc) {
    if (!prf) throw new Error("This passkey didn't return its encryption key");
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(w.enc.iv) }, await aesFromPrf(prf), unb64(w.enc.ct));
    secret = new TextDecoder().decode(pt);
  }
  sessionStorage.setItem(SESSION, secret!);
  return activate(w, Keypair.fromSecret(secret!));
}

export async function connectFreighter(): Promise<ActiveWallet> {
  const f = await import("@stellar/freighter-api");
  const conn = await f.isConnected();
  if (!conn.isConnected) throw new Error("Freighter isn't installed. Get it at freighter.app, or create a passkey wallet.");
  const access = await f.requestAccess();
  if (access.error) throw new Error(String(access.error.message ?? access.error));
  const net = await f.getNetworkDetails();
  if (net.networkPassphrase !== TESTNET.passphrase) throw new Error("Switch Freighter to Testnet first.");
  const w: StoredWallet = { kind: "freighter", publicKey: access.address, name: "Freighter" };
  localStorage.setItem(KEY, JSON.stringify(w));
  return activate(w);
}

function activate(w: StoredWallet, kp?: Keypair): ActiveWallet {
  if (kp) return { ...w, keypair: kp, signer: keypairSigner(kp) };
  const signer: Signer = {
    signTransaction: async (xdr, opts) => {
      const f = await import("@stellar/freighter-api");
      const r = await f.signTransaction(xdr, { networkPassphrase: TESTNET.passphrase, address: opts?.address ?? w.publicKey });
      if (r.error) throw new Error(String(r.error.message ?? r.error));
      return { signedTxXdr: r.signedTxXdr, signerAddress: r.signerAddress };
    },
    signAuthEntry: async (entry, opts) => {
      const f = await import("@stellar/freighter-api");
      const r = await f.signAuthEntry(entry, { networkPassphrase: TESTNET.passphrase, address: opts?.address ?? w.publicKey });
      if (r.error) throw new Error(String(r.error.message ?? r.error));
      return { signedAuthEntry: r.signedAuthEntry as unknown as string, signerAddress: r.signerAddress };
    },
  };
  return { ...w, signer };
}

// ----- onboarding: fund with Friendbot, trust USDC, swap XLM for USDC on the DEX -----

const horizon = new Horizon.Server(TESTNET.horizonUrl);

export async function accountState(publicKey: string, d: Deployment) {
  try {
    const acc = await horizon.loadAccount(publicKey);
    const usdc = acc.balances.find((b) => "asset_code" in b && b.asset_code === d.asset.code && b.asset_issuer === d.asset.issuer);
    const xlm = acc.balances.find((b) => b.asset_type === "native");
    return { exists: true, trusts: !!usdc, usdc: usdc?.balance ?? "0", xlm: xlm?.balance ?? "0" };
  } catch {
    return { exists: false, trusts: false, usdc: "0", xlm: "0" };
  }
}

export async function friendbot(publicKey: string) {
  const r = await fetch(`${TESTNET.friendbotUrl}/?addr=${publicKey}`);
  if (!r.ok && r.status !== 400) throw new Error("Friendbot couldn't fund the account");
}

export async function trustUsdc(w: ActiveWallet, d: Deployment) {
  const acc = await horizon.loadAccount(w.publicKey);
  const tx = new TransactionBuilder(acc, { fee: "1000", networkPassphrase: TESTNET.passphrase })
    .addOperation(Operation.changeTrust({ asset: new Asset(d.asset.code, d.asset.issuer) }))
    .setTimeout(120)
    .build();
  const { signedTxXdr } = await w.signer.signTransaction!(tx.toXDR(), { networkPassphrase: TESTNET.passphrase, address: w.publicKey });
  await horizon.submitTransaction(TransactionBuilder.fromXDR(signedTxXdr, TESTNET.passphrase));
}

/** How much USDC `xlm` buys right now on the Stellar DEX (best path), or null if there's no route. */
export async function swapQuote(xlm: string, d: Deployment): Promise<string | null> {
  const usdc = new Asset(d.asset.code, d.asset.issuer);
  const r = await horizon.strictSendPaths(Asset.native(), xlm, [usdc]).call();
  const best = r.records.sort((a, b) => Number(b.destination_amount) - Number(a.destination_amount))[0];
  return best ? best.destination_amount : null;
}

/**
 * Swap testnet XLM for USDC with a path payment to yourself on the Stellar DEX.
 * Accepts at most 2% less than the quote. Returns the tx hash and USDC received.
 */
export async function swapXlmForUsdc(w: ActiveWallet, d: Deployment, xlm: string): Promise<{ hash: string; usdc: string }> {
  const usdc = new Asset(d.asset.code, d.asset.issuer);
  const paths = await horizon.strictSendPaths(Asset.native(), xlm, [usdc]).call();
  const best = paths.records.sort((a, b) => Number(b.destination_amount) - Number(a.destination_amount))[0];
  if (!best) throw new Error("No XLM to USDC route on the DEX right now");
  const destMin = (Number(best.destination_amount) * 0.98).toFixed(7);
  const acc = await horizon.loadAccount(w.publicKey);
  const tx = new TransactionBuilder(acc, { fee: "10000", networkPassphrase: TESTNET.passphrase })
    .addOperation(
      Operation.pathPaymentStrictSend({
        sendAsset: Asset.native(),
        sendAmount: xlm,
        destination: w.publicKey,
        destAsset: usdc,
        destMin,
        path: best.path.map((p) => (p.asset_type === "native" ? Asset.native() : new Asset(p.asset_code!, p.asset_issuer!))),
      }),
    )
    .setTimeout(120)
    .build();
  const { signedTxXdr } = await w.signer.signTransaction!(tx.toXDR(), { networkPassphrase: TESTNET.passphrase, address: w.publicKey });
  const res = await horizon.submitTransaction(TransactionBuilder.fromXDR(signedTxXdr, TESTNET.passphrase));
  return { hash: res.hash, usdc: best.destination_amount };
}
