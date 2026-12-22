/**
 * Helpers shared by the scripts: local key storage,
 * Friendbot funding, classic Stellar operations and tx submission.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  Operation,
  rpc,
  scValToNative,
  TransactionBuilder,
  type xdr,
} from "@stellar/stellar-sdk";
import { TESTNET, explorerTx, type Deployment } from "@openanchor/shared";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const DATA_DIR = resolve(ROOT, ".data");
export const KEYS_FILE = resolve(DATA_DIR, "keys.json");
export const DEPLOYMENT_FILE = resolve(ROOT, "deployments/testnet.json");
/** Fresh build if there is one (npm run build:contracts), else the committed wasm the testnet deployment used. */
export const WASM_DIR = existsSync(resolve(ROOT, "contracts/target/wasm32v1-none/release/openanchor_escrow.wasm"))
  ? resolve(ROOT, "contracts/target/wasm32v1-none/release")
  : resolve(ROOT, "deployments/wasm");

export const rpcServer = new rpc.Server(TESTNET.rpcUrl);
export const horizon = new Horizon.Server(TESTNET.horizonUrl);

// ----- keys -----

type KeyStore = Record<string, string>;

function loadKeys(): KeyStore {
  return existsSync(KEYS_FILE) ? JSON.parse(readFileSync(KEYS_FILE, "utf8")) : {};
}

/** Get or create a named testnet keypair, kept in .data/keys.json (gitignored). */
export function key(name: string): Keypair {
  const keys = loadKeys();
  if (!keys[name]) {
    keys[name] = Keypair.random().secret();
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(KEYS_FILE, JSON.stringify(keys, null, 2));
  }
  return Keypair.fromSecret(keys[name]);
}

// ----- deployment record -----

export function readDeployment(): Deployment {
  if (!existsSync(DEPLOYMENT_FILE)) throw new Error("No deployment found. Run `npm run deploy` first.");
  return JSON.parse(readFileSync(DEPLOYMENT_FILE, "utf8"));
}

export function writeJson(file: string, data: unknown) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
}

// ----- accounts -----

export async function fund(kp: Keypair): Promise<void> {
  try {
    await horizon.loadAccount(kp.publicKey());
    return;
  } catch {
    /* not funded yet */
  }
  const res = await fetch(`${TESTNET.friendbotUrl}/?addr=${kp.publicKey()}`);
  if (!res.ok && res.status !== 400) throw new Error(`Friendbot failed for ${kp.publicKey()}: ${res.status}`);
}

/** Submit classic operations from `source`, signed by `signers` (default: source). */
export async function classic(source: Keypair, ops: xdr.Operation[], signers: Keypair[] = [source]): Promise<string> {
  const account = await horizon.loadAccount(source.publicKey());
  const tx = new TransactionBuilder(account, { fee: String(Number(BASE_FEE) * 10), networkPassphrase: TESTNET.passphrase })
    .setTimeout(60);
  ops.forEach((op) => tx.addOperation(op));
  const built = tx.build();
  signers.forEach((s) => built.sign(s));
  const res = await horizon.submitTransaction(built);
  return res.hash;
}

export async function hasTrustline(account: string, asset: Asset): Promise<boolean> {
  const acc = await horizon.loadAccount(account);
  return acc.balances.some(
    (b) => "asset_code" in b && b.asset_code === asset.getCode() && b.asset_issuer === asset.getIssuer(),
  );
}

export async function ensureTrustline(kp: Keypair, asset: Asset): Promise<string | null> {
  if (await hasTrustline(kp.publicKey(), asset)) return null;
  return classic(kp, [Operation.changeTrust({ asset })]);
}

export async function balance(account: string, asset: Asset): Promise<string> {
  const acc = await horizon.loadAccount(account);
  const b = acc.balances.find(
    (b) => "asset_code" in b && b.asset_code === asset.getCode() && b.asset_issuer === asset.getIssuer(),
  );
  return b ? b.balance : "0";
}

/** Buy USDC with testnet XLM on the Stellar DEX (path payment to yourself, 2% slippage). */
export async function swapXlmForUsdc(kp: Keypair, usdc: Asset, xlm: string): Promise<{ hash: string; usdc: string }> {
  const paths = await horizon.strictSendPaths(Asset.native(), xlm, [usdc]).call();
  const best = paths.records.sort((a, b) => Number(b.destination_amount) - Number(a.destination_amount))[0];
  if (!best) throw new Error("No XLM to USDC route on the testnet DEX");
  const hash = await classic(kp, [
    Operation.pathPaymentStrictSend({
      sendAsset: Asset.native(),
      sendAmount: xlm,
      destination: kp.publicKey(),
      destAsset: usdc,
      destMin: (Number(best.destination_amount) * 0.98).toFixed(7),
      path: best.path.map((p) => (p.asset_type === "native" ? Asset.native() : new Asset(p.asset_code!, p.asset_issuer!))),
    }),
  ]);
  return { hash, usdc: best.destination_amount };
}

// ----- soroban -----

/** Prepare (simulate), sign and submit one Soroban operation. */
export async function soroban(source: Keypair, op: xdr.Operation): Promise<{ hash: string; returnValue: unknown }> {
  const account = await rpcServer.getAccount(source.publicKey());
  const raw = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: TESTNET.passphrase })
    .addOperation(op)
    .setTimeout(60)
    .build();
  const tx = await rpcServer.prepareTransaction(raw);
  tx.sign(source);
  const sent = await rpcServer.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error(`Submit failed: ${sent.errorResult?.toXDR("base64")}`);
  for (let i = 0; i < 60; i++) {
    const got = await rpcServer.getTransaction(sent.hash);
    if (got.status === "SUCCESS") {
      return { hash: sent.hash, returnValue: got.returnValue ? scValToNative(got.returnValue) : undefined };
    }
    if (got.status === "FAILED") throw new Error(`Transaction failed: ${sent.hash}`);
    await sleep(1000);
  }
  throw new Error(`Timed out: ${sent.hash}`);
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ----- output -----

export function step(label: string, hash?: string | null) {
  const pad = label.padEnd(44, " ");
  console.log(hash ? `  ✓ ${pad} ${explorerTx(hash)}` : `  ✓ ${label}`);
}

export function heading(s: string) {
  console.log(`\n${s}`);
}
