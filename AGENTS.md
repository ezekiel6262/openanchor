# AGENTS.md

OpenAnchor: bonded cash agents on Stellar. Soroban contracts for the agent registry and bonds, escrow and disputes; a TypeScript anchor server (SEP-1/10/24/38, SEP-7 payment requests); a Next.js app. The README explains the product; this file is the short version for running and changing it.

## Run

Needs Node 22 and npm. No Rust, accounts or environment variables.

```bash
npm install
npm run demo   # first run deploys the contracts to testnet (~1 min), then builds and serves http://localhost:3000
```

- App: http://localhost:3000/app. Landing page: http://localhost:3000. stellar.toml: http://localhost:3000/.well-known/stellar.toml
- `npm run deploy` creates new testnet keys with Friendbot and deploys the committed wasm; keys go to `.data/keys.json` (gitignored, never commit it).
- Live deployment: https://openanchor.vercel.app

## Test

```bash
npm run typecheck
npm run -ws --if-present test   # shared package and anchor server (no Rust needed)
npm run test:contracts          # Soroban contract tests (needs Rust)
```

## Layout

- `contracts/`: Soroban contracts (registry, escrow, disputes) in Rust; built wasm and SHA256 sums are committed.
- `anchor-server/`: Express anchor: SEP endpoints, indexer, matching, relayer, keeper, point-of-sale charges.
- `app/`: Next.js app; the anchor also runs inside it on Vercel (`app/src/app/anchor/[...path]`).
- `packages/shared/`: types, quotes, SEP-7 signing, contract clients.
- `scripts/`: deploy, an outside SEP-24 wallet (`sep24-wallet.ts`) and an outside SEP-7 payer (`pos.ts`).

## Rules

- Testnet only. Never print or commit secrets (`.data/`, `.env*`).
- The fiat leg (bank, mobile money, cash) is off-chain between user and agent; everything else is on Stellar.
