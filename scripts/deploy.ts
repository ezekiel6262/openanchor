/**
 * Deploy OpenAnchor to Stellar testnet.
 *
 *   npm run build:contracts && npm run deploy
 *
 * 1. Creates and funds the admin, arbiter, issuer and anchor accounts.
 * 2. Issues test USDC and deploys its Stellar Asset Contract.
 * 3. Uploads and instantiates the registry, escrow and disputes contracts.
 * 4. Wires them together and writes deployments/testnet.json.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Address, Asset, hash, nativeToScVal, Operation } from "@stellar/stellar-sdk";
import { explorerContract, TESTNET, toUnits, type Deployment } from "@openanchor/shared";
import {
  classic,
  DEPLOYMENT_FILE,
  ensureTrustline,
  fund,
  heading,
  key,
  soroban,
  step,
  WASM_DIR,
  writeJson,
} from "./lib/env.ts";

const LIMITS = { basic: "500", verified: "10000", unbondingSecs: 7 * 24 * 3600, evidenceSecs: 24 * 3600 };

async function main() {
  const txs: Record<string, string> = {};
  const admin = key("admin");
  const arbiter = key("arbiter");
  const issuer = key("issuer");
  const anchor = key("anchor");
  key("sep10"); // SEP-10 signing key (never needs funding)
  key("jwt"); // random secret for SEP-10 JWTs in local dev

  heading("Accounts (Friendbot)");
  for (const [name, kp] of Object.entries({ admin, arbiter, issuer, anchor })) {
    await fund(kp);
    step(`${name.padEnd(8)} ${kp.publicKey()}`);
  }

  heading("Test USDC");
  const usdc = new Asset("USDC", issuer.publicKey());
  const sacId = usdc.contractId(TESTNET.passphrase);
  try {
    const r = await soroban(admin, Operation.createStellarAssetContract({ asset: usdc }));
    txs.deploy_usdc_sac = r.hash;
    step("USDC Stellar Asset Contract", r.hash);
  } catch (e) {
    step(`USDC Stellar Asset Contract already deployed (${(e as Error).message.slice(0, 40)})`);
  }
  const tl = await ensureTrustline(anchor, usdc);
  if (tl) step("anchor trustline", tl);
  txs.mint_anchor = await classic(issuer, [
    Operation.payment({ destination: anchor.publicKey(), asset: usdc, amount: "100000" }),
  ]);
  step("mint 100,000 USDC to anchor (faucet float)", txs.mint_anchor);

  heading("Contracts");
  const ids: Record<string, string> = {};
  const wasmHash: Record<string, Buffer> = {};
  for (const name of ["registry", "escrow", "disputes"]) {
    const wasm = readFileSync(resolve(WASM_DIR, `openanchor_${name}.wasm`));
    const r = await soroban(admin, Operation.uploadContractWasm({ wasm }));
    wasmHash[name] = Buffer.from(hash(wasm));
    txs[`upload_${name}`] = r.hash;
    step(`upload ${name}.wasm (${(wasm.length / 1024).toFixed(1)} KB)`, r.hash);
  }

  const addr = (a: string) => nativeToScVal(Address.fromString(a), { type: "address" });
  const u64 = (n: number) => nativeToScVal(n, { type: "u64" });
  const i128 = (s: string) => nativeToScVal(toUnits(s), { type: "i128" });

  const create = async (name: string, args: ReturnType<typeof nativeToScVal>[]) => {
    const r = await soroban(
      admin,
      Operation.createCustomContract({
        address: Address.fromString(admin.publicKey()),
        wasmHash: wasmHash[name],
        constructorArgs: args,
      }),
    );
    ids[name] = String(r.returnValue);
    txs[`create_${name}`] = r.hash;
    step(`create ${name}  ${ids[name]}`, r.hash);
  };

  await create("registry", [
    addr(admin.publicKey()),
    addr(sacId),
    u64(LIMITS.unbondingSecs),
    i128(LIMITS.basic),
    i128(LIMITS.verified),
  ]);
  await create("escrow", [addr(admin.publicKey()), addr(sacId), addr(ids.registry)]);
  await create("disputes", [
    addr(admin.publicKey()),
    addr(arbiter.publicKey()),
    addr(ids.escrow),
    addr(ids.registry),
    u64(LIMITS.evidenceSecs),
  ]);

  heading("Wiring");
  const call = (contract: string, fn: string, args: ReturnType<typeof nativeToScVal>[]) =>
    soroban(admin, Operation.invokeContractFunction({ contract, function: fn, args }));
  let r = await call(ids.registry, "set_operators", [addr(ids.escrow), addr(ids.disputes)]);
  txs.registry_set_operators = r.hash;
  step("registry.set_operators(escrow, disputes)", r.hash);
  r = await call(ids.escrow, "set_disputes", [addr(ids.disputes)]);
  txs.escrow_set_disputes = r.hash;
  step("escrow.set_disputes(disputes)", r.hash);

  const deployment: Deployment = {
    network: "testnet",
    deployedAt: new Date().toISOString(),
    asset: { code: "USDC", issuer: issuer.publicKey(), contractId: sacId, decimals: 7 },
    contracts: { registry: ids.registry, escrow: ids.escrow, disputes: ids.disputes },
    accounts: { admin: admin.publicKey(), arbiter: arbiter.publicKey(), anchor: anchor.publicKey() },
    limits: LIMITS,
    txs,
  };
  writeJson(DEPLOYMENT_FILE, deployment);

  heading("Done. Wrote deployments/testnet.json");
  for (const [n, id] of Object.entries(ids)) console.log(`  ${n.padEnd(9)} ${explorerContract(id)}`);
  console.log(`  usdc      ${explorerContract(sacId)}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
