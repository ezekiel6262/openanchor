/**
 * Anchor server tests: SEP-1, SEP-10, SEP-24, SEP-38 and agent matching,
 * run against the Express app in-process. No indexer, keeper or chain writes:
 * agents are injected into the in-memory index. SEP-10 looks the (new,
 * unfunded) account up on testnet Horizon, so that one test needs network.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "oa-test-"));
process.env.PUBLIC_URL = "http://localhost:0";

const { Keypair, TransactionBuilder, WebAuth } = await import("@stellar/stellar-sdk");
const { TESTNET, setRates } = await import("@openanchor/shared");
// Fixed rates so quotes are deterministic (the server loads live ones in production).
setRates({ NGN: 1550, KES: 129, GHS: 15.4, ZAR: 18.2, PHP: 58.5, INR: 85.2, MXN: 19.6, BRL: 5.9 });
type AgentView = import("@openanchor/shared").AgentView;
const { createApp } = await import("../src/server.ts");
const { agents } = await import("../src/indexer.ts");
const { match } = await import("../src/matching.ts");
const { config } = await import("../src/config.ts");
const { db } = await import("../src/store.ts");

let server: Server;
let base = "";

function agent(over: Partial<AgentView>): AgentView {
  return {
    address: Keypair.random().publicKey(),
    name: "Agent",
    country: "NG",
    methods: ["bank"],
    rateBps: 60,
    tier: "Basic",
    online: true,
    bond: "1000",
    locked: "0",
    unbonding: "0",
    freeCapacity: "1000",
    maxTrade: "500",
    tradesCompleted: 0,
    tradesRefunded: 0,
    disputesWon: 0,
    disputesLost: 0,
    volume: "0",
    slashedTotal: "0",
    registeredAt: 0,
    ...over,
  };
}

const cheap = agent({ name: "Cheap", rateBps: 40, maxTrade: "100", profile: { initials: "CH", city: "Lagos", distanceKm: 1, avgPayMins: 9, reviews: [], bio: "" } });
const big = agent({ name: "Big", rateBps: 90, bond: "8000", tier: "Verified", maxTrade: "8000", methods: ["bank", "cash"], profile: { initials: "BG", city: "Lagos", distanceKm: 2, avgPayMins: 3, reviews: [], bio: "" } });
const offline = agent({ name: "Offline", rateBps: 10, online: false });
const ghana = agent({ name: "Accra", country: "GH", rateBps: 20, methods: ["mobile_money"] });

before(async () => {
  for (const a of [cheap, big, offline, ghana]) agents.set(a.address, a);
  await new Promise<void>((ok) => {
    server = createApp().listen(0, () => ok());
  });
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

const get = (p: string, init?: RequestInit) => fetch(base + p, init);
async function json(p: string, init?: RequestInit) {
  const r = await get(p, init);
  return { status: r.status, body: await r.json() };
}

async function login(kp = Keypair.random()) {
  const ch = await json(`/auth?account=${kp.publicKey()}`);
  assert.equal(ch.status, 200);
  const tx = TransactionBuilder.fromXDR(ch.body.transaction, TESTNET.passphrase);
  tx.sign(kp);
  const r = await json("/auth", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ transaction: tx.toXDR() }) });
  return { kp, ...r };
}

describe("SEP-1", () => {
  test("stellar.toml lists every endpoint, the signing key and USDC", async () => {
    const r = await get("/.well-known/stellar.toml");
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("access-control-allow-origin"), "*");
    const toml = await r.text();
    assert.match(toml, /NETWORK_PASSPHRASE = "Test SDF Network ; September 2015"/);
    assert.match(toml, new RegExp(`SIGNING_KEY = "${config.sep10.publicKey()}"`));
    for (const k of ["WEB_AUTH_ENDPOINT", "TRANSFER_SERVER_SEP0024", "ANCHOR_QUOTE_SERVER"]) assert.match(toml, new RegExp(`${k} = "http`));
    assert.match(toml, new RegExp(`issuer = "${config.deployment.asset.issuer}"`));
  });
});

describe("SEP-10", () => {
  test("challenge is a valid SEP-10 transaction signed by the server", async () => {
    const kp = Keypair.random();
    const { body } = await json(`/auth?account=${kp.publicKey()}`);
    const read = WebAuth.readChallengeTx(body.transaction, config.sep10.publicKey(), TESTNET.passphrase, config.homeDomain, new URL(config.publicUrl).host);
    assert.equal(read.clientAccountID, kp.publicKey());
  });

  test("signed challenge returns a JWT; an unsigned one is refused", async () => {
    const ok = await login();
    assert.equal(ok.status, 200);
    assert.equal(typeof ok.body.token, "string");

    const kp = Keypair.random();
    const ch = await json(`/auth?account=${kp.publicKey()}`);
    const bad = await json("/auth", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ transaction: ch.body.transaction }) });
    assert.ok(bad.status >= 400, `expected an error, got ${bad.status}`);

    const other = TransactionBuilder.fromXDR(ch.body.transaction, TESTNET.passphrase);
    other.sign(Keypair.random());
    const wrong = await json("/auth", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ transaction: other.toXDR() }) });
    assert.ok(wrong.status >= 400, `expected an error, got ${wrong.status}`);
  });

  test("missing account is a 400", async () => {
    assert.equal((await get("/auth")).status, 400);
  });
});

describe("SEP-24", () => {
  test("info lists USDC for deposit and withdraw", async () => {
    const { body } = await json("/sep24/info");
    assert.equal(body.deposit.USDC.enabled, true);
    assert.equal(body.withdraw.USDC.enabled, true);
  });

  test("interactive endpoints need a SEP-10 token", async () => {
    const r = await get("/sep24/transactions/withdraw/interactive", { method: "POST", body: new URLSearchParams({ asset_code: "USDC" }) });
    assert.equal(r.status, 403);
  });

  test("withdraw flow: hosted page, agent list, bond check, submit", async () => {
    const { kp, body } = await login();
    const auth = { Authorization: `Bearer ${body.token}` };
    const start = await json("/sep24/transactions/withdraw/interactive", {
      method: "POST",
      headers: auth,
      body: new URLSearchParams({ asset_code: "USDC", account: kp.publicKey(), amount: "200" }),
    });
    assert.equal(start.status, 200);
    assert.equal(start.body.type, "interactive_customer_info_needed");
    const url = new URL(start.body.url);
    assert.match(url.pathname, new RegExp(`/ramp/${start.body.id}$`));
    const t = url.searchParams.get("t")!;

    // The hosted page needs its view token.
    assert.equal((await get(`/sep24/interactive/${start.body.id}?t=nope`)).status, 404);

    const tx = await json(`/sep24/transaction?id=${start.body.id}`, { headers: auth });
    assert.equal(tx.body.transaction.status, "incomplete");
    assert.equal(tx.body.transaction.kind, "withdrawal");

    // Only agents whose bond covers 200 USDC, in Nigeria, by bank.
    const list = await json(`/sep24/interactive/${start.body.id}/agents?t=${t}&amount=200&currency=NGN&method=bank`);
    assert.deepEqual(list.body.agents.map((a: AgentView) => a.name), ["Big"]);

    // Submitting an agent whose bond is too small is refused.
    const post = (b: object) =>
      json(`/sep24/interactive/${start.body.id}/submit?t=${t}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });
    const small = await post({ amount: "200", currency: "NGN", method: "bank", agent: cheap.address });
    assert.equal(small.status, 400);
    assert.match(small.body.error, /bond/);

    const ok = await post({ amount: "200", currency: "NGN", method: "bank", agent: big.address, payoutDetails: "GTBank 0123456789" });
    assert.equal(ok.status, 200);
    const after = await json(`/sep24/transaction?id=${start.body.id}`, { headers: auth });
    assert.equal(after.body.transaction.status, "pending_user_transfer_start");
    assert.equal(after.body.transaction.withdraw_anchor_account, config.deployment.accounts.anchor);
    assert.match(after.body.transaction.withdraw_memo, /^oa-/);
    assert.equal(after.body.transaction.amount_in, "200.00");

    // Another user's token can't see it.
    const stranger = await login();
    const seen = await get(`/sep24/transaction?id=${start.body.id}`, { headers: { Authorization: `Bearer ${stranger.body.token}` } });
    assert.equal(seen.status, 404);
  });
});

describe("point of sale (SEP-7 charges)", () => {
  test("stellar.toml publishes the key that signs payment requests", async () => {
    const toml = await (await get("/.well-known/stellar.toml")).text();
    assert.match(toml, new RegExp(`URI_REQUEST_SIGNING_KEY = "${config.sep10.publicKey()}"`));
  });

  test("prices in USDC, rounding up to 7 decimals", async () => {
    const { usdcFor } = await import("../src/charges.ts");
    assert.equal(usdcFor(2000, 1378.74), "1.4505999");
    assert.equal(usdcFor(1378.74, 1378.74), "1.0000000");
  });

  test("only a signed-in merchant who can receive USDC gets a charge", async () => {
    const post = (token?: string) => json("/api/charges", { method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ local: 2000, currency: "NGN" }) });
    assert.equal((await post()).status, 403);
    const m = await login();
    const r = await post(m.body.token); // a fresh key has no account, so no USDC trustline
    assert.equal(r.status, 400);
    assert.match(r.body.error, /trustline/);
    assert.equal((await json("/api/charges/nope")).status, 404);
  });

  test("sales and purchases list only paid charges, by merchant or by payer", async () => {
    const shop = Keypair.random().publicKey(), buyer = Keypair.random().publicKey();
    const base = { merchantName: "Shop", local: "100.00", currency: "NGN", amount: "0.0700000", rate: 1400, memo: "", uri: "", createdAt: 1, expiresAt: 2 };
    db.charges.t1 = { ...base, id: "t1", merchant: shop, memo: "oa-pay-t1", status: "paid", payer: buyer, paidTx: "ab", paidAt: 5 };
    db.charges.t2 = { ...base, id: "t2", merchant: shop, memo: "oa-pay-t2", status: "pending" };
    assert.deepEqual((await json(`/api/charges?merchant=${shop}`)).body.charges.map((c: { id: string }) => c.id), ["t1"]);
    assert.deepEqual((await json(`/api/charges?payer=${buyer}`)).body.charges.map((c: { id: string }) => c.id), ["t1"]);
    assert.deepEqual((await json(`/api/charges?payer=${shop}`)).body.charges, []);
    assert.equal((await json("/api/charges?payer=nope")).status, 400);
    assert.equal((await json("/api/charges/memo/oa-pay-t1")).body.charge.id, "t1");
    assert.equal((await json("/api/charges/memo/oa-pay-zz")).status, 404);
    delete db.charges.t1;
    delete db.charges.t2;
  });
});

describe("cash points", () => {
  test("only the agent itself can publish its cash point, and agents show it", async () => {
    const me = Keypair.random();
    const a = agent({ name: "Kiosk", address: me.publicKey(), methods: ["cash"] });
    agents.set(a.address, a);
    const put = (token: string | undefined, body: unknown) =>
      json(`/api/agents/${a.address}/cashpoint`, { method: "PUT", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
    const cp = { place: "Shop 12, Allen Avenue", area: "Ikeja, Lagos", hours: "Mon–Sat 9am–7pm" };

    assert.equal((await put(undefined, cp)).status, 403);
    const stranger = await login();
    assert.equal((await put(stranger.body.token, cp)).status, 403);

    const owner = await login(me);
    assert.equal((await put(owner.body.token, { place: "", area: "Ikeja" , hours: "x"})).status, 400);
    const ok = await put(owner.body.token, cp);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.agent.profile.cashPoint.place, cp.place);
    const shownAgent = await json(`/api/agents/${a.address}`);
    assert.equal(shownAgent.body.agent.profile.cashPoint.area, "Ikeja, Lagos");

    assert.equal((await put(owner.body.token, { place: "", area: "", hours: "" })).status, 200);
    assert.equal((await json(`/api/agents/${a.address}`)).body.agent.profile?.cashPoint, undefined);
    agents.delete(a.address);
  });
});

describe("matching", () => {
  test("filters by online, bond, country and method", () => {
    assert.deepEqual(match({ amount: "50", currency: "NGN", method: "bank" }).map((a) => a.name), ["Cheap", "Big"]);
    assert.deepEqual(match({ amount: "150", currency: "NGN" }).map((a) => a.name), ["Big"]);
    // Cash meetups need a published cash point.
    assert.deepEqual(match({ amount: "50", currency: "NGN", method: "cash" }), []);
    db.cashPoints[big.address] = { place: "Shop 12, Allen Avenue", area: "Ikeja, Lagos", hours: "9am–7pm", updatedAt: 1 };
    assert.deepEqual(match({ amount: "50", currency: "NGN", method: "cash" }).map((a) => a.name), ["Big"]);
    delete db.cashPoints[big.address];
    assert.deepEqual(match({ amount: "50", currency: "GHS" }).map((a) => a.name), ["Accra"]);
    assert.deepEqual(match({ amount: "9000", currency: "NGN" }), []);
  });

  test("sorts and excludes", () => {
    assert.deepEqual(match({ currency: "NGN", sort: "fastest" }).map((a) => a.name), ["Big", "Cheap"]);
    assert.deepEqual(match({ currency: "NGN", sort: "highest_bond" }).map((a) => a.name), ["Big", "Cheap"]);
    assert.deepEqual(match({ currency: "NGN", exclude: big.address }).map((a) => a.name), ["Cheap"]);
  });
});

describe("SEP-38", () => {
  const usdc = () => `stellar:USDC:${config.deployment.asset.issuer}`;

  test("info lists USDC and fiat assets", async () => {
    const { body } = await json("/sep38/info");
    const names = body.assets.map((a: { asset: string }) => a.asset);
    assert.ok(names.includes(usdc()));
    assert.ok(names.includes("iso4217:NGN"));
  });

  test("price for selling USDC uses the best agent spread", async () => {
    const { status, body } = await json(`/sep38/price?sell_asset=${encodeURIComponent(usdc())}&buy_asset=iso4217:NGN&sell_amount=100&context=sep24`);
    assert.equal(status, 200);
    // Cheap (40 bps) is the best NGN agent that can cover 100 USDC.
    // SEP-38 `price` is sell units per buy unit (USDC per NGN).
    const ngnPerUsdc = 1550 * (1 - 40 / 10_000);
    assert.ok(Math.abs(1 / Number(body.price) - ngnPerUsdc) < 0.5, `1/price = ${1 / Number(body.price)}`);
    assert.equal(Number(body.sell_amount), 100);
  });

  test("bad requests are 400", async () => {
    assert.equal((await get(`/sep38/price?sell_asset=${encodeURIComponent(usdc())}&buy_asset=iso4217:NGN`)).status, 400);
    assert.equal((await get(`/sep38/prices`)).status, 400);
  });
});

describe("store claims", () => {
  test("only one of several concurrent claims on a record wins, and a fresh claim blocks later ones", async () => {
    const { claim } = await import("../src/store.ts");
    (db.sep24 as Record<string, unknown>)["claim-test"] = { id: "claim-test", kind: "withdrawal", status: "pending_user_transfer_start" };
    const results = await Promise.all([1, 2, 3, 4].map(() => claim("sep24", "claim-test", "openClaim")));
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal(await claim("sep24", "claim-test", "openClaim"), false);
    assert.equal(await claim("sep24", "missing", "openClaim"), false);
    // A claim whose owner died long ago can be taken over.
    (db.sep24 as Record<string, { openClaim?: string }>)["claim-test"].openClaim = "dead:1";
    assert.equal(await claim("sep24", "claim-test", "openClaim"), true);
  });
});
