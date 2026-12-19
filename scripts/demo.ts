/**
 * One-command proof: runs every trust guarantee on testnet and prints each
 * transaction hash.
 *
 *   npm run demo
 *
 * 1. Happy path: Tolu cashes out 200 USDC with Amara. USDC goes to escrow,
 *    Amara accepts and commits a hash of her bank transfer reference, Tolu
 *    signs the release on "her phone" (an auth entry, not a transaction) and
 *    Amara's side submits it, as with the QR handshake in the app.
 * 2. Cheating path: Jon accepts 100 USDC and never pays. Tolu disputes, the
 *    arbiter rules, Jon's bond is slashed, Tolu gets the escrow back plus the
 *    slashed amount.
 * 3. Timeout: Lena accepts 25 USDC and goes silent. After the deadline,
 *    anyone triggers the refund.
 * 4. Bond too small: a 400 USDC trade against Kofi's 1,200 bond beyond his
 *    free capacity is refused by the contract.
 */
import { Asset } from "@stellar/stellar-sdk";
import {
  clients,
  explainError,
  explorerContract,
  explorerTx,
  keypairSigner,
  METHOD,
  send,
  sha256,
  signRelease,
  submitSignedRelease,
  toAgentView,
  toUnits,
} from "@openanchor/shared";
import { resolve } from "node:path";
import { balance, heading, key, readDeployment, ROOT, sleep, writeJson } from "./lib/env.ts";

const d = readDeployment();
const usdc = new Asset(d.asset.code, d.asset.issuer);
const results: Record<string, Record<string, string>> = {};

function log(flow: string, label: string, hash: string) {
  (results[flow] ??= {})[label] = hash;
  console.log(`  ✓ ${label.padEnd(40)} ${explorerTx(hash)}`);
}

const as = (name: string) => {
  const kp = key(name);
  return { kp, c: clients({ deployment: d, publicKey: kp.publicKey(), signer: keypairSigner(kp) }) };
};

async function agentState(addr: string) {
  const { c } = as("anchor");
  const r = await (await c).registry.get_agent({ agent: addr });
  return toAgentView(addr, r.result);
}

async function openCashOut(user: ReturnType<typeof as>, agent: string, amount: string, windowSecs: number, flow: string) {
  const quote = sha256(JSON.stringify({ amount, currency: "NGN", at: Date.now() }));
  const r = await send<bigint>(
    await (await user.c).escrow.open_trade({
      kind: 0,
      funder: user.kp.publicKey(),
      user: user.kp.publicKey(),
      agent,
      amount: toUnits(amount),
      method: METHOD.bank,
      rate_bps: 50,
      quote_hash: quote,
      window_secs: BigInt(windowSecs),
    }),
  );
  const id = Number(r.result);
  log(flow, `open_trade #${id} (${amount} USDC into escrow)`, r.hash);
  return id;
}

async function main() {
  const tolu = as("user_tolu");
  const amara = as("agent_amara");
  const jon = as("agent_jon");
  const lena = as("agent_lena");
  const kofi = as("agent_kofi");
  const arbiter = as("arbiter");
  const relayer = key("anchor");

  console.log(`Escrow   ${explorerContract(d.contracts.escrow)}`);
  console.log(`Registry ${explorerContract(d.contracts.registry)}`);
  console.log(`Tolu has ${await balance(tolu.kp.publicKey(), usdc)} USDC`);

  // ---------------------------------------------------------------- 1
  heading("1. Happy path: cash out 200 USDC with Amara, released by QR handshake");
  const before = await balance(amara.kp.publicKey(), usdc);
  const t1 = await openCashOut(tolu, amara.kp.publicKey(), "200", 900, "happy");
  log("happy", "accept (Amara)", (await send(await (await amara.c).escrow.accept({ id: BigInt(t1) }))).hash);
  log(
    "happy",
    "mark_sent (hash of bank reference)",
    (await send(await (await amara.c).escrow.mark_sent({ id: BigInt(t1), receipt_hash: sha256(`GTB-TRF-${t1}-${Date.now()}`) }))).hash,
  );
  // Tolu counts the money, then signs the release on her device (no tx, no fee).
  const signed = await signRelease({ deployment: d, tradeId: t1, funder: tolu.kp, simulateAs: relayer.publicKey() });
  console.log(`  · Tolu signed release auth (valid until ledger ${signed.validUntilLedger}); QR payload ${signed.authXdr[0].length} chars`);
  // The scanner submits it and pays the fee.
  const relHash = await submitSignedRelease({ deployment: d, tradeId: t1, authXdr: signed.authXdr, relayer });
  log("happy", "release (Tolu's signature, relayed)", relHash);
  const after = await balance(amara.kp.publicKey(), usdc);
  console.log(`  · Amara's USDC: ${before} -> ${after}`);

  // ---------------------------------------------------------------- 2
  heading("2. Cheating path: Jon accepts 100 USDC and never pays");
  const jonBefore = await agentState(jon.kp.publicKey());
  const toluBefore = await balance(tolu.kp.publicKey(), usdc);
  const t2 = await openCashOut(tolu, jon.kp.publicKey(), "100", 900, "cheat");
  log("cheat", "accept (Jon)", (await send(await (await jon.c).escrow.accept({ id: BigInt(t2) }))).hash);
  console.log("  · Jon goes silent…");
  log(
    "cheat",
    "open_dispute (Tolu: didn't receive money)",
    (
      await send(
        await (await tolu.c).disputes.open_dispute({
          trade_id: BigInt(t2),
          opener: tolu.kp.publicKey(),
          reason: 0,
          evidence_hash: sha256("Waited 15 minutes, no transfer. Agent stopped replying."),
        }),
      )
    ).hash,
  );
  const ruling = await send<bigint>(await (await arbiter.c).disputes.rule({ trade_id: BigInt(t2), user_wins: true }));
  log("cheat", "rule (user wins: refund + slash)", ruling.hash);
  const jonAfter = await agentState(jon.kp.publicKey());
  console.log(`  · Jon's bond: ${jonBefore.bond} -> ${jonAfter.bond} USDC, disputes lost: ${jonAfter.disputesLost}`);
  console.log(`  · Tolu's USDC: ${toluBefore} -> ${await balance(tolu.kp.publicKey(), usdc)} (escrow back + 100 from Jon's bond)`);

  // ---------------------------------------------------------------- 3
  heading("3. Timeout: Lena accepts 25 USDC and goes silent; refund after the deadline");
  const t3 = await openCashOut(tolu, lena.kp.publicKey(), "25", 60, "timeout");
  log("timeout", "accept (Lena)", (await send(await (await lena.c).escrow.accept({ id: BigInt(t3) }))).hash);
  try {
    await send(await (await as("anchor").c).escrow.refund_after_deadline({ id: BigInt(t3) }));
    console.log("  ✗ refund before deadline was accepted");
    process.exitCode = 1;
  } catch (e) {
    console.log(`  · refund before deadline: refused (${explainError(e)})`);
  }
  console.log("  · waiting 65 s for the payment window to pass…");
  await sleep(65_000);
  // Anyone can trigger it; here the anchor's keeper account does.
  log("timeout", "refund_after_deadline (anyone)", (await send(await (await as("anchor").c).escrow.refund_after_deadline({ id: BigInt(t3) }))).hash);

  // ---------------------------------------------------------------- 4
  heading("4. Bond too small: the contract refuses a trade bigger than the agent's free bond");
  const ravi = await agentState(key("agent_ravi").publicKey());
  console.log(`  · Ravi: bond ${ravi.bond} USDC, Verified (limit 10,000). Opening 6,000 USDC…`);
  try {
    await openCashOut(tolu, ravi.address, "6000", 900, "refused");
    console.log("  ✗ unexpectedly accepted");
    process.exitCode = 1;
  } catch (e) {
    console.log(`  ✓ refused by contract: ${explainError(e)}`);
  }
  console.log(`  · Kofi (Basic, limit 500): opening 600 USDC…`);
  try {
    await openCashOut(tolu, kofi.kp.publicKey(), "600", 900, "refused");
    console.log("  ✗ unexpectedly accepted");
    process.exitCode = 1;
  } catch (e) {
    console.log(`  ✓ refused by contract: ${explainError(e)}`);
  }

  writeJson(resolve(ROOT, "deployments/demo-run.json"), { ranAt: new Date().toISOString(), trades: { happy: t1, cheat: t2, timeout: t3 }, txs: results });
  heading("All flows done. Hashes saved to deployments/demo-run.json");
}

main().catch((e) => {
  console.error(explainError(e));
  console.error(e);
  process.exit(1);
});
