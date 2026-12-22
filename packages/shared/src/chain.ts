/**
 * Thin, typed access to the three OpenAnchor contracts.
 *
 * Uses the SDK's spec-driven `contract.Client`, which reads each contract's
 * interface from the chain, so there is no generated code to keep in sync.
 * Works in Node (server, scripts) and in the browser (web app).
 */
import {
  Account,
  Address,
  contract,
  Keypair,
  rpc,
  SorobanDataBuilder,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { Buffer } from "buffer";
import { fromUnits } from "./amounts.ts";
import { TESTNET, type Deployment } from "./network.ts";
import {
  KIND,
  methodFromFlag,
  methodsFromFlags,
  RULING,
  STATUS,
  TIER,
  type AgentView,
  type DisputeView,
  type TradeView,
} from "./types.ts";

type Fn<T> = Extract<T, (...args: never[]) => unknown>;
/** Function-form signers only (17.x also allows a bare Keypair for signTransaction). */
export type Signer = {
  signTransaction?: Fn<contract.ClientOptions["signTransaction"]>;
  signAuthEntry?: Fn<contract.ClientOptions["signAuthEntry"]>;
};

export interface ChainOptions {
  deployment: Deployment;
  rpcUrl?: string;
  /** Account that sources (and pays for) transactions. */
  publicKey?: string;
  signer?: Signer;
}

/** Signer for a raw keypair (server, scripts, browser local wallet). */
export function keypairSigner(kp: Keypair): Signer {
  return contract.basicNodeSigner(kp, TESTNET.passphrase) as Signer;
}

const specCache = new Map<string, contract.Spec>();

async function client(contractId: string, o: ChainOptions): Promise<contract.Client> {
  const rpcUrl = o.rpcUrl ?? TESTNET.rpcUrl;
  const opts: contract.ClientOptions = {
    contractId,
    rpcUrl,
    networkPassphrase: TESTNET.passphrase,
    publicKey: o.publicKey,
    ...o.signer,
  };
  let spec = specCache.get(contractId);
  if (!spec) {
    const c = await contract.Client.from(opts);
    specCache.set(contractId, c.spec);
    return c;
  }
  return new contract.Client(spec, opts);
}

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface Clients {
  registry: Any;
  escrow: Any;
  disputes: Any;
}

/** Spec-typed clients; every method returns an AssembledTransaction. */
export async function clients(o: ChainOptions): Promise<Clients> {
  const { registry, escrow, disputes } = o.deployment.contracts;
  const [r, e, d] = await Promise.all([client(registry, o), client(escrow, o), client(disputes, o)]);
  return { registry: r, escrow: e, disputes: d };
}

export interface Sent<T> {
  hash: string;
  result: T;
}

/** Sign, submit and wait. Returns the tx hash and the decoded return value. */
/**
 * Headroom on top of the simulated resources. A simulation reflects the ledger
 * a few seconds before the transaction lands; if a record grew in between (an
 * agent's "I've sent the money" adds a payment hash to the trade), the exact
 * budget fails on-chain with "resource limit exceeded". The unused part of the
 * fee is cheap; a failed release is not.
 */
export function padResources<T>(tx: contract.AssembledTransaction<T>): void {
  const data = tx.simulationData.transactionData as unknown as {
    resources: { instructions: number; diskReadBytes: number; writeBytes: number };
    resourceFee: bigint | number | string;
  };
  const r = data.resources;
  const padded = new SorobanDataBuilder(data as never)
    .setResources(
      Math.min(Math.ceil(r.instructions * 1.25) + 200_000, 100_000_000),
      r.diskReadBytes + Math.ceil(r.diskReadBytes / 4) + 1024,
      r.writeBytes + Math.ceil(r.writeBytes / 4) + 1024,
    )
    .setResourceFee((BigInt(data.resourceFee) * 3n) / 2n + 50_000n)
    .build();
  (tx as unknown as { simulationTransactionData: unknown }).simulationTransactionData = padded;
}

export async function send<T = unknown>(tx: contract.AssembledTransaction<T>): Promise<Sent<T>> {
  padResources(tx);
  let sent: contract.SentTransaction<T>;
  try {
    sent = await tx.signAndSend();
  } catch (e) {
    // The SDK can trip over a failed transaction's result ("reading 'type'");
    // say what actually happened.
    const msg = (e as Error).message ?? String(e);
    if (e instanceof TypeError) throw new Error(`The network rejected the transaction (${msg}). Nothing moved; try again.`);
    throw e;
  }
  const hash =
    sent.sendTransactionResponse?.hash ??
    (sent.getTransactionResponse as { txHash?: string } | undefined)?.txHash ??
    "";
  return { hash, result: sent.result as T };
}

/** Run a read-only call (simulation only, no signature). */
export async function read<T>(tx: contract.AssembledTransaction<T>): Promise<T> {
  return tx.result as T;
}

// ----- decoding on-chain structs into app views -----

const hex = (b: unknown): string =>
  b == null ? "" : Buffer.from(b as Uint8Array).toString("hex");
const enumIndex = (v: unknown): number =>
  typeof v === "number" ? v : typeof v === "object" && v && "tag" in v ? Number((v as { tag: unknown }).tag) : Number(v);

export function toAgentView(address: string, a: Any, maxTrade?: bigint): AgentView {
  const bond = BigInt(a.bond);
  const locked = BigInt(a.locked);
  return {
    address,
    name: String(a.name),
    country: String(a.country),
    methods: methodsFromFlags(Number(a.methods)),
    rateBps: Number(a.rate_bps),
    tier: TIER[enumIndex(a.tier)] ?? "Basic",
    online: Boolean(a.online),
    bond: fromUnits(bond),
    locked: fromUnits(locked),
    unbonding: fromUnits(BigInt(a.unbonding)),
    freeCapacity: fromUnits(bond - locked),
    maxTrade: fromUnits(maxTrade ?? bond - locked),
    tradesCompleted: Number(a.trades_completed),
    tradesRefunded: Number(a.trades_refunded),
    disputesWon: Number(a.disputes_won),
    disputesLost: Number(a.disputes_lost),
    volume: fromUnits(BigInt(a.volume)),
    slashedTotal: fromUnits(BigInt(a.slashed_total)),
    registeredAt: Number(a.registered_at),
  };
}

export function toTradeView(t: Any): TradeView {
  return {
    id: Number(t.id),
    kind: KIND[enumIndex(t.kind)],
    status: STATUS[enumIndex(t.status)],
    user: String(t.user),
    agent: String(t.agent),
    funder: String(t.funder),
    amount: fromUnits(BigInt(t.amount)),
    method: methodFromFlag(Number(t.method)),
    rateBps: Number(t.rate_bps),
    quoteHash: hex(t.quote_hash),
    receiptHash: t.receipt_hash ? hex(t.receipt_hash) : undefined,
    openedAt: Number(t.opened_at),
    deadline: Number(t.deadline),
    closedAt: Number(t.closed_at),
  };
}

export function toDisputeView(d: Any): DisputeView {
  return {
    tradeId: Number(d.trade_id),
    opener: String(d.opener),
    user: String(d.user),
    agent: String(d.agent),
    amount: fromUnits(BigInt(d.amount)),
    reason: Number(d.reason),
    evidence: (d.evidence ?? []).map((e: Any) => ({ party: String(e.party), hash: hex(e.hash), at: Number(e.at) })),
    openedAt: Number(d.opened_at),
    evidenceUntil: Number(d.evidence_until),
    ruling: RULING[enumIndex(d.ruling)],
    slashed: fromUnits(BigInt(d.slashed)),
    ruledAt: Number(d.ruled_at),
  };
}

// ----- QR handshake: pre-signed release -----

/**
 * The funder signs the authorization for `escrow.release(id)` on their own
 * device, without submitting anything. The result is a base64 XDR blob that
 * fits in a QR code (via a short code on the anchor server). Whoever scans it
 * (the agent's app, or the anchor's relayer) wraps it in a transaction and
 * pays the fee. The signature expires after `validForLedgers` (~5s each).
 */
export async function signRelease(opts: {
  deployment: Deployment;
  tradeId: number;
  funder: Keypair | { publicKey: string; signAuthEntry: NonNullable<Signer["signAuthEntry"]> };
  /** Any funded account; only used to simulate. */
  simulateAs: string;
  validForLedgers?: number;
  rpcUrl?: string;
}): Promise<{ authXdr: string[]; validUntilLedger: number }> {
  const server = new rpc.Server(opts.rpcUrl ?? TESTNET.rpcUrl);
  const funderPk = opts.funder instanceof Keypair ? opts.funder.publicKey() : opts.funder.publicKey;
  const signer: Signer =
    opts.funder instanceof Keypair ? keypairSigner(opts.funder) : { signAuthEntry: opts.funder.signAuthEntry };
  const { escrow } = await clients({ deployment: opts.deployment, publicKey: opts.simulateAs, rpcUrl: opts.rpcUrl });
  const tx: contract.AssembledTransaction<null> = await escrow.release({ id: BigInt(opts.tradeId) });
  const latest = await server.getLatestLedger();
  const validUntilLedger = latest.sequence + (opts.validForLedgers ?? 60);
  await tx.signAuthEntries({ address: funderPk, signAuthEntry: signer.signAuthEntry, expiration: validUntilLedger });
  const op = tx.built!.operations[0] as { auth?: xdr.SorobanAuthorizationEntry[] };
  return { authXdr: (op.auth ?? []).map((a) => a.toXDR("base64")), validUntilLedger };
}

/**
 * Submit a pre-signed release from `signRelease`. Rebuilds the call with the
 * relayer as source, re-simulates with the funder's signed auth attached, and
 * sends it. Returns the transaction hash.
 */
export async function submitSignedRelease(opts: {
  deployment: Deployment;
  tradeId: number;
  authXdr: string[];
  relayer: Keypair;
  rpcUrl?: string;
}): Promise<string> {
  const server = new rpc.Server(opts.rpcUrl ?? TESTNET.rpcUrl);
  const source = await server.getAccount(opts.relayer.publicKey());
  const auth = opts.authXdr.map((a) => xdr.SorobanAuthorizationEntry.fromXDR(a, "base64"));
  const hostFn = xdr.HostFunction.hostFunctionTypeInvokeContract(
    new xdr.InvokeContractArgs({
      contractAddress: Address.fromString(opts.deployment.contracts.escrow).toScAddress(),
      functionName: "release",
      args: [xdr.ScVal.scvU64(xdr.Uint64.fromString(String(opts.tradeId)))],
    }),
  );
  const op = new xdr.Operation({
    sourceAccount: null,
    body: xdr.OperationBody.invokeHostFunction(new xdr.InvokeHostFunctionOp({ hostFunction: hostFn, auth })),
  });
  const raw = new TransactionBuilder(new Account(source.accountId(), source.sequenceNumber()), {
    fee: "1000000",
    networkPassphrase: TESTNET.passphrase,
  })
    .addOperation(op)
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(raw);
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  // assembleTransaction keeps our signed auth (it only fills empty auth).
  const prepared = rpc.assembleTransaction(raw, sim).build();
  prepared.sign(opts.relayer);
  return sendAndWait(server, prepared);
}

export async function sendAndWait(
  server: rpc.Server,
  tx: ReturnType<TransactionBuilder["build"]>,
): Promise<string> {
  const res = await server.sendTransaction(tx);
  if (res.status === "ERROR") throw new Error(`Submit failed: ${JSON.stringify(res.errorResult?.toXDR("base64"))}`);
  const hash = res.hash;
  for (let i = 0; i < 60; i++) {
    const got = await server.getTransaction(hash);
    if (got.status === "SUCCESS") return hash;
    if (got.status === "FAILED") throw new Error(`Transaction ${hash} failed`);
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`Timed out waiting for ${hash}`);
}
