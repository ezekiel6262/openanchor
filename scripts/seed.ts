/**
 * Seed testnet with demo agents and a demo user.
 *
 *   npm run seed
 *
 * Each agent gets a funded account, test USDC, an on-chain registration and a
 * bond. Off-chain profile details (initials, city, reviews, bot behaviour) go
 * to deployments/agents.json, which the anchor server serves.
 */
import { Asset, Operation } from "@stellar/stellar-sdk";
import {
  clients,
  keypairSigner,
  METHOD,
  send,
  toUnits,
  type AgentProfile,
  type MethodKey,
} from "@openanchor/shared";
import { resolve } from "node:path";
import { classic, ensureTrustline, fund, heading, key, readDeployment, ROOT, step, writeJson } from "./lib/env.ts";

interface SeedAgent {
  key: string;
  name: string;
  country: string;
  methods: MethodKey[];
  rateBps: number;
  bond: string;
  verified: boolean;
  profile: AgentProfile;
}

export const SEED_AGENTS: SeedAgent[] = [
  {
    key: "agent_amara",
    name: "Amara M.",
    country: "NG",
    methods: ["bank", "mobile_money", "cash"],
    rateBps: 50,
    bond: "2500",
    verified: true,
    profile: {
      initials: "AM",
      city: "Lagos",
      distanceKm: 0.8,
      avgPayMins: 6,
      bot: "honest",
      reviews: ["Paid in five minutes, released with the QR code at the shop. Smooth.", "Good rate and quick replies in chat."],
    },
  },
  {
    key: "agent_lena",
    name: "Lena K.",
    country: "NG",
    methods: ["bank", "mobile_money"],
    rateBps: 60,
    bond: "1800",
    verified: false,
    profile: { initials: "LK", city: "Lagos", avgPayMins: 4, bot: "honest", reviews: ["Fastest bank transfer I've had."] },
  },
  {
    key: "agent_ravi",
    name: "Ravi S.",
    country: "NG",
    methods: ["bank"],
    rateBps: 70,
    bond: "5000",
    verified: true,
    profile: { initials: "RS", city: "Lagos", distanceKm: 2.1, avgPayMins: 9, bot: "honest", reviews: ["Handles big amounts."] },
  },
  {
    key: "agent_jon",
    name: "Jon O.",
    country: "NG",
    methods: ["bank", "cash"],
    rateBps: 80,
    bond: "3200",
    verified: false,
    // Demo villain: accepts trades and never pays, so the dispute flow can be shown.
    profile: { initials: "JO", city: "Lagos", distanceKm: 3.4, avgPayMins: 12, bot: "never_pays", reviews: ["Cash meetups too."] },
  },
  {
    key: "agent_kofi",
    name: "Kofi A.",
    country: "GH",
    methods: ["mobile_money", "cash"],
    rateBps: 55,
    bond: "1200",
    verified: false,
    profile: { initials: "KA", city: "Accra", distanceKm: 1.2, avgPayMins: 5, bot: "honest", reviews: ["MoMo in minutes."] },
  },
];

export const DEMO_USERS = [{ key: "user_tolu", name: "Tolu Adeyemi", usdc: "1240.50" }];

async function main() {
  const d = readDeployment();
  const issuer = key("issuer");
  const admin = key("admin");
  const usdc = new Asset(d.asset.code, d.asset.issuer);
  const profiles: Record<string, AgentProfile & { name: string }> = {};
  const txs: Record<string, string> = {};

  heading("Demo users");
  for (const u of DEMO_USERS) {
    const kp = key(u.key);
    await fund(kp);
    await ensureTrustline(kp, usdc);
    const h = await classic(issuer, [Operation.payment({ destination: kp.publicKey(), asset: usdc, amount: u.usdc })]);
    txs[`fund_${u.key}`] = h;
    step(`${u.name} ${kp.publicKey()} +${u.usdc} USDC`, h);
  }

  heading("Agents");
  const adminClients = await clients({ deployment: d, publicKey: admin.publicKey(), signer: keypairSigner(admin) });
  for (const a of SEED_AGENTS) {
    const kp = key(a.key);
    await fund(kp);
    await ensureTrustline(kp, usdc);
    // Bond plus 1,000 USDC float for cash-in trades.
    const float = (Number(a.bond) + 1000).toFixed(0);
    await classic(issuer, [Operation.payment({ destination: kp.publicKey(), asset: usdc, amount: float })]);

    const c = await clients({ deployment: d, publicKey: kp.publicKey(), signer: keypairSigner(kp) });
    const registered = await (await c.registry.is_agent({ agent: kp.publicKey() })).result;
    if (!registered) {
      const r = await send(
        await c.registry.register_agent({
          agent: kp.publicKey(),
          name: a.name,
          country: a.country,
          methods: a.methods.reduce((f, m) => f | METHOD[m], 0),
          rate_bps: a.rateBps,
        }),
      );
      txs[`register_${a.key}`] = r.hash;
      step(`register ${a.name}`, r.hash);
      const b = await send(await c.registry.deposit_bond({ agent: kp.publicKey(), amount: toUnits(a.bond) }));
      txs[`bond_${a.key}`] = b.hash;
      step(`bond ${a.bond} USDC`, b.hash);
      if (a.verified) {
        const t = await send(await adminClients.registry.set_tier({ agent: kp.publicKey(), tier: 1 }));
        txs[`tier_${a.key}`] = t.hash;
        step(`set tier Verified (SEP-12 KYC simulated)`, t.hash);
      }
    } else {
      step(`${a.name} already registered`);
    }
    profiles[kp.publicKey()] = { name: a.name, ...a.profile };
  }

  writeJson(resolve(ROOT, "deployments/agents.json"), profiles);
  writeJson(resolve(ROOT, "deployments/seed-txs.json"), txs);
  heading("Done. Wrote deployments/agents.json");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
