/**
 * Point of sale, end to end, as an outside wallet would see it.
 *
 *   npm run -w scripts pos -- https://openanchor.vercel.app            # make a charge, pay it, see it marked paid
 *   npm run -w scripts pos -- https://openanchor.vercel.app --uri '<web+stellar:pay?...>'   # pay a charge shown in the app
 *
 * The paying side uses nothing from OpenAnchor but the SEP-7 link and the
 * origin domain's stellar.toml (URI_REQUEST_SIGNING_KEY).
 */
import { Asset, Keypair, Memo, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { explorerTx, parsePayUri, TESTNET, verifyPayUri } from "@openanchor/shared";
import { ensureTrustline, fund, heading, horizon, sleep, swapXlmForUsdc } from "./lib/env.ts";

const BASE = (process.argv[2] ?? "http://localhost:3000").replace(/\/$/, "");
const at = process.argv.indexOf("--uri");
const GIVEN = at > 0 ? process.argv[at + 1] : undefined;
const PRICE = Number(process.argv[process.argv.indexOf("--price") + 1]) || 2000;

async function json(url: string, init?: RequestInit) {
  const r = await fetch(url, init);
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${url}: ${r.status} ${JSON.stringify(body)}`);
  return body;
}

async function login(kp: Keypair): Promise<string> {
  const c = await json(`${BASE}/auth?account=${kp.publicKey()}`);
  const tx = TransactionBuilder.fromXDR(c.transaction, TESTNET.passphrase);
  tx.sign(kp);
  return (await json(`${BASE}/auth`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ transaction: tx.toXDR() }) })).token;
}

async function wallet(label: string, usdc: Asset, xlmToSwap?: string) {
  const kp = Keypair.random();
  await fund(kp);
  await ensureTrustline(kp, usdc);
  if (xlmToSwap) {
    const s = await swapXlmForUsdc(kp, usdc, xlmToSwap);
    console.log(`  ✓ ${label} ${kp.publicKey()} swapped ${xlmToSwap} XLM for ${Number(s.usdc).toFixed(2)} USDC   ${explorerTx(s.hash)}`);
  } else console.log(`  ✓ ${label} ${kp.publicKey()} (funded, trusts USDC)`);
  return kp;
}

async function main() {
  heading(`Point of sale against ${BASE}`);
  const issuer = (await fetch(`${BASE}/.well-known/stellar.toml`).then((r) => r.text())).match(/issuer = "(G[A-Z2-7]{55})"/)![1];
  const usdc = new Asset("USDC", issuer);

  let uri = GIVEN;
  let chargeId: string | undefined;
  if (!uri) {
    const shop = await wallet("shop", usdc);
    const { charge } = await json(`${BASE}/api/charges`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${await login(shop)}` },
      body: JSON.stringify({ local: PRICE, currency: "NGN", note: "2 bags of rice", name: "Test shop" }),
    });
    chargeId = charge.id;
    uri = charge.uri as string;
    console.log(`  ✓ charge ${charge.id}: NGN ${charge.local} = ${charge.amount} USDC at ${charge.rate}`);
  }
  console.log(`  ✓ SEP-7 link: ${uri.slice(0, 90)}…`);

  // ---- the customer's wallet: only the link and the origin's stellar.toml
  const req = parsePayUri(uri);
  const toml = await fetch(`https://${req.originDomain}/.well-known/stellar.toml`).then((r) => r.text());
  const key = toml.match(/^URI_REQUEST_SIGNING_KEY = "([A-Z0-9]{56})"/m)?.[1];
  if (!key || !verifyPayUri(req, key)) throw new Error("signature does not verify against the origin's URI_REQUEST_SIGNING_KEY");
  console.log(`  ✓ signature verified against ${req.originDomain}'s URI_REQUEST_SIGNING_KEY ${key.slice(0, 8)}…`);
  console.log(`  ✓ request: ${req.amount} ${req.assetCode} to ${req.destination.slice(0, 8)}…, memo ${req.memo}, "${req.msg}"`);

  const customer = await wallet("customer", usdc, "50");
  const acc = await horizon.loadAccount(customer.publicKey());
  const tx = new TransactionBuilder(acc, { fee: "1000", networkPassphrase: TESTNET.passphrase, memo: Memo.text(req.memo!) })
    .addOperation(Operation.payment({ destination: req.destination, asset: new Asset(req.assetCode!, req.assetIssuer!), amount: req.amount! }))
    .setTimeout(60)
    .build();
  tx.sign(customer);
  const paid = await horizon.submitTransaction(tx);
  console.log(`  ✓ paid   ${explorerTx(paid.hash)}`);

  if (!chargeId) return;
  for (let i = 0; i < 30; i++) {
    const { charge } = await json(`${BASE}/api/charges/${chargeId}`);
    if (charge.status === "paid") {
      console.log(`  ✓ charge marked paid by the anchor: tx ${charge.paidTx.slice(0, 12)}…, payer ${charge.payer.slice(0, 8)}…`);
      return;
    }
    await sleep(2000);
  }
  throw new Error("the anchor never saw the payment");
}

main().catch((e) => {
  console.error("✗", e.message);
  process.exit(1);
});
