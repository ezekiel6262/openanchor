import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@stellar/stellar-sdk";
import { parsePayUri, payUri, verifyPayUri } from "./sep7.ts";

const req = {
  destination: Keypair.random().publicKey(), amount: "1.4512345", assetCode: "USDC",
  assetIssuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5", memo: "oa-pay-1a2b3c4d5e",
  memoType: "MEMO_TEXT", msg: "Zek's Kiosk: ₦2,000.00 · 2 bags of rice", originDomain: "openanchor.vercel.app",
};

test("a signed pay request parses back and verifies against the signing key", () => {
  const kp = Keypair.random();
  const u = payUri(req, kp);
  assert.ok(u.startsWith("web+stellar:pay?destination="));
  const p = parsePayUri(u);
  assert.equal(p.amount, req.amount);
  assert.equal(p.memo, req.memo);
  assert.equal(p.msg, req.msg);
  assert.equal(p.originDomain, req.originDomain);
  assert.ok(verifyPayUri(p, kp.publicKey()));
  assert.ok(!verifyPayUri(p, Keypair.random().publicKey()), "another key must not verify");
});

test("changing the amount breaks the signature", () => {
  const kp = Keypair.random();
  const u = payUri(req, kp).replace("amount=1.4512345", "amount=0.0000001");
  assert.ok(!verifyPayUri(parsePayUri(u), kp.publicKey()));
});

test("non-SEP-7 text is refused", () => {
  assert.throws(() => parsePayUri("https://example.com"));
  assert.throws(() => parsePayUri("web+stellar:pay?amount=1"));
});
