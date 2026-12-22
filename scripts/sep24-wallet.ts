/**
 * Acts like any third-party Stellar wallet against the anchor server, using
 * only standard SEP calls, to prove the agent network works with wallets
 * that know nothing about OpenAnchor.
 *
 *   npm run -w scripts sep24 -- http://localhost:3000
 *
 * Fresh account -> SEP-1 toml -> SEP-10 login -> SEP-24 withdraw ->
 * (hosted page choices, as a user would click them) -> USDC payment with
 * memo -> escrow trade with a bonded agent -> agent pays -> user confirms ->
 * completed.
 */
import { Asset, Keypair, Memo, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { explorerTx, TESTNET } from "@openanchor/shared";
import { ensureTrustline, fund, heading, horizon, sleep, swapXlmForUsdc } from "./lib/env.ts";

const BASE = (process.argv[2] ?? "http://localhost:3000").replace(/\/$/, "");
const AMOUNT = process.argv[3] ?? "50";
/** --hosted: leave the hosted page to a person (or a browser test) instead of driving its API. */
const HOSTED = process.argv.includes("--hosted");
/** --deposit: test a cash-in (SEP-24 deposit) instead of a cash-out. */
const DEPOSIT = process.argv.includes("--deposit");
/** --agent G...: trade with this agent instead of the best match. */
const AGENT = process.argv[process.argv.indexOf("--agent") + 1]?.startsWith("G") ? process.argv[process.argv.indexOf("--agent") + 1] : undefined;
const pickAgent = (list: { address: string; name: string; bond: string }[]) => {
  const a = AGENT ? list.find((x) => x.address === AGENT) : list[0];
  if (!a) throw new Error(AGENT ? `Agent ${AGENT} can't take this trade` : "No bonded agent can take this trade right now");
  return a;
};

async function json(url: string, init?: RequestInit) {
  const r = await fetch(url, init);
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${init?.method ?? "GET"} ${url} -> ${r.status} ${JSON.stringify(body)}`);
  return body;
}

function parseToml(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of s.split("\n")) {
    const m = line.match(/^([A-Z_0-9]+)\s*=\s*"(.*)"\s*$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

async function main() {
  heading(`SEP-24 wallet test against ${BASE}`);
  const toml = parseToml(await fetch(`${BASE}/.well-known/stellar.toml`).then((r) => r.text()));
  const issuer = (await fetch(`${BASE}/.well-known/stellar.toml`).then((r) => r.text())).match(/issuer = "(G[A-Z2-7]{55})"/)![1];
  const usdc = new Asset("USDC", issuer);
  console.log(`  ✓ SEP-1 toml: auth ${toml.WEB_AUTH_ENDPOINT}, sep24 ${toml.TRANSFER_SERVER_SEP0024}`);

  const user = Keypair.random();
  await fund(user);
  await ensureTrustline(user, usdc);
  const swap = await swapXlmForUsdc(user, usdc, "500");
  console.log(`  ✓ new wallet ${user.publicKey()} swapped 500 XLM for ${Number(swap.usdc).toFixed(2)} USDC on the DEX   ${explorerTx(swap.hash)}`);

  // SEP-10
  const ch = await json(`${toml.WEB_AUTH_ENDPOINT}?account=${user.publicKey()}`);
  const chTx = TransactionBuilder.fromXDR(ch.transaction, TESTNET.passphrase);
  chTx.sign(user);
  const { token } = await json(toml.WEB_AUTH_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ transaction: chTx.toXDR() }),
  });
  console.log("  ✓ SEP-10 token issued");
  const auth = { Authorization: `Bearer ${token}` };
  if (DEPOSIT) return deposit(toml.TRANSFER_SERVER_SEP0024, auth, user);

  // SEP-24 withdraw
  const start = await json(`${toml.TRANSFER_SERVER_SEP0024}/transactions/withdraw/interactive`, {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ asset_code: "USDC", account: user.publicKey(), amount: AMOUNT }),
  });
  console.log(`  ✓ interactive URL: ${start.url}`);

  const u = new URL(start.url);
  const t = u.searchParams.get("t")!;
  if (HOSTED) {
    console.log(`\n  → Open the URL above in a browser, pick an agent and continue there.\n`);
  } else {
  // What the user does on the hosted page: pick NGN, bank, the best agent.
  const { agents } = await json(`${BASE}/sep24/interactive/${start.id}/agents?t=${t}&amount=${AMOUNT}&currency=NGN&method=bank`);
  const agent = pickAgent(agents);
  await json(`${BASE}/sep24/interactive/${start.id}/submit?t=${t}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ amount: AMOUNT, currency: "NGN", method: "bank", agent: agent.address, payoutDetails: process.env.PAYOUT_DETAILS ?? "Bank account on file" }),
  });
  console.log(`  ✓ hosted page: ${AMOUNT} USDC -> NGN by bank with ${agent.name} (bond ${agent.bond})`);
  console.log(`  → ${agent.name} now accepts and pays from agent mode`);
  }

  const poll = async (want: string[], label: string) => {
    for (let i = 0; i < 900; i++) {
      const { transaction } = await json(`${toml.TRANSFER_SERVER_SEP0024}/transaction?id=${start.id}`, { headers: auth });
      if (want.includes(transaction.status)) return transaction;
      if (transaction.status === "error") throw new Error(transaction.message);
      await sleep(2000);
    }
    throw new Error(`timed out waiting for ${label}`);
  };

  const pending = await poll(["pending_user_transfer_start"], "pending_user_transfer_start");
  const payHash = await payWithMemo(user, pending.withdraw_anchor_account, usdc, pending.amount_in, pending.withdraw_memo);
  console.log(`  ✓ wallet paid ${pending.amount_in} USDC, memo ${pending.withdraw_memo}   ${explorerTx(payHash)}`);

  const locked = await poll(["pending_anchor", "pending_external", "pending_user"], "escrow");
  console.log(`  ✓ ${locked.status}: ${locked.message}`);
  const paid = await poll(["pending_user"], "agent payment");
  console.log(`  ✓ ${paid.status}: ${paid.message}`);

  // The user checks their bank app, then confirms on the hosted page.
  if (HOSTED) {
    console.log("  → waiting for the user to tap \"I've received the money\" on the hosted page");
  } else {
    const conf = await json(`${BASE}/sep24/interactive/${start.id}/confirm?t=${t}`, { method: "POST" });
    console.log(`  ✓ user confirmed; release signed by the anchor (escrow funder)   ${explorerTx(conf.hash)}`);
  }
  const done = await poll(["completed"], "completed");
  console.log(`  ✓ ${done.status}: ${done.message}`);
  console.log(`    amount_in ${done.amount_in} USDC, amount_out ${done.amount_out} ${String(done.amount_out_asset).replace("iso4217:", "")}, fee ${done.amount_fee} USDC, ${done.external_transaction_id}`);
}

/** SEP-24 deposit: cash handed to the agent, who locks USDC in escrow and releases it to the wallet. */
async function deposit(sep24: string, auth: Record<string, string>, user: Keypair) {
  const start = await json(`${sep24}/transactions/deposit/interactive`, {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ asset_code: "USDC", account: user.publicKey(), amount: AMOUNT }),
  });
  console.log(`  ✓ interactive URL: ${start.url}`);
  const t = new URL(start.url).searchParams.get("t")!;
  const { agents } = await json(`${BASE}/sep24/interactive/${start.id}/agents?t=${t}&amount=${AMOUNT}&currency=NGN&method=cash`);
  const agent = pickAgent(agents);
  await json(`${BASE}/sep24/interactive/${start.id}/submit?t=${t}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ amount: AMOUNT, currency: "NGN", method: "cash", agent: agent.address }),
  });
  console.log(`  ✓ hosted page: ${AMOUNT} USDC <- NGN cash with ${agent.name} (bond ${agent.bond})`);
  console.log(`  → ${agent.name} now locks the USDC in escrow from agent mode`);
  const poll = async (want: string[], label: string) => {
    for (let i = 0; i < 900; i++) {
      const { transaction } = await json(`${sep24}/transaction?id=${start.id}`, { headers: auth });
      if (want.includes(transaction.status)) return transaction;
      if (transaction.status === "error") throw new Error(transaction.message);
      await sleep(2000);
    }
    throw new Error(`timed out waiting for ${label}`);
  };
  const locked = await poll(["pending_user_transfer_start"], "escrow");
  console.log(`  ✓ ${locked.status}: ${locked.message}`);
  await json(`${BASE}/sep24/interactive/${start.id}/paid?t=${t}`, { method: "POST" });
  console.log(`  ✓ user says the cash was handed over; ${agent.name} counts it and releases from agent mode`);
  const done = await poll(["completed"], "completed");
  console.log(`  ✓ ${done.status}: ${done.message}   ${done.stellar_transaction_id ? explorerTx(done.stellar_transaction_id) : ""}`);
}

/** Wallet-side payment with memo, like any wallet does for SEP-24. */
export async function payWithMemo(user: Keypair, to: string, asset: Asset, amount: string, memo: string) {
  const acc = await horizon.loadAccount(user.publicKey());
  const tx = new TransactionBuilder(acc, { fee: "1000", networkPassphrase: TESTNET.passphrase })
    .addOperation(Operation.payment({ destination: to, asset, amount }))
    .addMemo(Memo.text(memo))
    .setTimeout(60)
    .build();
  tx.sign(user);
  return (await horizon.submitTransaction(tx)).hash;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
