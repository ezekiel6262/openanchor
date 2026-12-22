# OpenAnchor

**Anyone can be an anchor.** OpenAnchor turns everyday people into bonded cash-in and cash-out agents for Stellar. Each agent locks a USDC bond in a Soroban contract. Every trade sits in Soroban escrow, and an agent can only take trades their free bond covers. If an agent cheats and loses the dispute, the bond pays the user back.

To any Stellar wallet the whole network looks like **one anchor**. It speaks SEP-1, SEP-10, SEP-24 and SEP-38, so a wallet adds one home domain and its users can reach every agent behind it.

**Live on testnet:** https://openanchor.vercel.app. The app, the API and the anchor (stellar.toml at https://openanchor.vercel.app/.well-known/stellar.toml) are one deployment. Any SEP-24 wallet on testnet can use `openanchor.vercel.app` as its home domain.

Built for **Stellar Hacks: Full Orbit**. It runs on testnet with test USDC, and the fiat side of each trade is simulated (see [What's on-chain vs off-chain](#whats-on-chain-vs-off-chain)).

```
npm install && npm run demo      # runs the happy path, a cheating agent getting slashed, a timeout refund
                                 # and two "bond too small" refusals on testnet, printing every tx hash
```

---

## Contents

- [How it works](#how-it-works)
- [Contracts on testnet](#contracts-on-testnet)
- [Transactions you can check](#transactions-you-can-check)
- [Setup in under 5 minutes](#setup-in-under-5-minutes)
- [What's on-chain vs off-chain](#whats-on-chain-vs-off-chain)
- [Testing with a real SEP-24 wallet](#testing-with-a-real-sep-24-wallet)
- [Tests](#tests)
- [Repository layout](#repository-layout)
- [Hosting](#hosting)
- [Limits and roadmap](#limits-and-roadmap)

## How it works

```
 any Stellar wallet ──SEP-1/10/24/38──┐
                                      ▼
 OpenAnchor web app ──── /api ──── anchor server ───── Soroban RPC / Horizon (testnet)
 (passkey or Freighter)             │  matching, SEP-24 hosted page,      │
                                    │  indexer, keeper, QR relay          ▼
                                    │                        ┌────────────────────────┐
                                    └──── signs only as ───▶ │ registry  bonds, tiers, │
                                          anchor / relayer   │           reputation    │
                                                             │ escrow    trades        │
                                                             │ disputes  rulings,slash │
                                                             └────────────────────────┘
```

**Cash out (USDC → local money)**

1. The user picks an amount and a payout method (bank, mobile money or cash). Only agents whose free bond covers the amount are listed. The contract enforces the same rule.
2. `escrow.open_trade` moves the user's USDC into escrow and locks the same amount of the agent's bond in the registry.
3. The agent accepts, pays out, and calls `mark_sent` with a sha256 of their transfer reference.
4. The user checks the money arrived, then shows a **QR code**. It is a Soroban auth entry for `escrow.release(id)`, signed with the user's passkey wallet and valid for about 5 minutes. The agent scans it, and the server relays it on-chain. Nothing can be released without the user's signature.
5. If the agent never pays, anyone can call `refund_after_deadline` once the window ends, and the USDC goes back to the user. Once the agent has marked the payment sent, only a dispute can settle the trade.

**Cash in (local money → USDC):** the same flow in reverse. The agent locks their own USDC in escrow for the user, the user hands over the cash, and the agent signs the release. If the user never pays, the trade expires and the agent is not blamed.

**Disputes:** the user, agent or funder can `open_dispute`, which freezes the escrow. Both sides `submit_evidence`; only hashes go on-chain, and the text and files stay on the server. The arbiter then calls `rule`:

| Ruling | Escrow | Bond | Reputation |
|---|---|---|---|
| User wins | refunded to the user | **the trade amount is slashed from the bond to the user**, taken from the active bond first, then from funds still unbonding | `disputes_lost += 1` |
| Agent wins | released to the agent | untouched | `disputes_won += 1` |

Unbonding takes 7 days, so an agent can't pull their bond out right before a dispute lands.

**Third-party wallets (SEP-24):** a wallet calls `/sep24/transactions/withdraw/interactive` and opens our hosted page. There the user picks the amount, currency, method and agent. The wallet then pays the anchor account with a memo, and the anchor opens the escrow as funder. When the user confirms on the hosted page, the anchor signs the release. A dispute opened there is filed by the anchor on the user's behalf. Deposits work the same way, with the agent as funder. `scripts/sep24-wallet.ts` runs this flow as an independent wallet would.

**Tiers:** new agents are Basic, with trades up to 500 USDC. Verified agents (after a SEP-12 KYC check, which the admin sets on testnet) can take up to 10,000. Either way, a trade must fit in the agent's free bond.

### Screens (testnet, Chromium at 390 px)

Cash out: amount, matched agents, agent profile, trade in escrow.
![Cash out](docs/screens/cash-out-1.png)

Agent paid, passkey-signed QR release, receipt, activity.
![Release and receipt](docs/screens/cash-out-2.png)

A cheating agent: the arbiter rules for the user, and the escrow is refunded and the bond slashed.
![Dispute](docs/screens/dispute.png)

The SEP-24 hosted page a third-party wallet opens, from agent choice to completion.
![SEP-24](docs/screens/sep24-hosted.png)

Agent mode: register with a bond, then accept and mark a request as paid.
![Agent mode](docs/screens/agent-mode.png)

## Contracts on testnet

| Contract | ID | wasm sha256 |
|---|---|---|
| Registry | [`CAEX4X2YCEYV6D3L7D4F24RLLNMXEKNC2HXWUZIFAUQTSHE74FT6EWCB`](https://stellar.expert/explorer/testnet/contract/CAEX4X2YCEYV6D3L7D4F24RLLNMXEKNC2HXWUZIFAUQTSHE74FT6EWCB) | `68e2452d…e215fe` |
| Escrow | [`CBAELAFAM5K5NQGQEFGYG4BBYPNZDOY4I2WZMJACQHSVU7E65XZNA2GA`](https://stellar.expert/explorer/testnet/contract/CBAELAFAM5K5NQGQEFGYG4BBYPNZDOY4I2WZMJACQHSVU7E65XZNA2GA) | `c7be566c…b647d5` |
| Disputes | [`CA4JHPHQPCCYKRO2T65KDV36FIJ3CZBUOVWEUOBAVD67DOW5HGAAF5HT`](https://stellar.expert/explorer/testnet/contract/CA4JHPHQPCCYKRO2T65KDV36FIJ3CZBUOVWEUOBAVD67DOW5HGAAF5HT) | `597e8ef8…7bd7d6` |
| Test USDC (SAC) | [`CDRNC3SBIM7S7MOADTJGIJ7OX3BE3MXMG6H4BUGLUBCGC6P2Q7QSI4JC`](https://stellar.expert/explorer/testnet/contract/CDRNC3SBIM7S7MOADTJGIJ7OX3BE3MXMG6H4BUGLUBCGC6P2Q7QSI4JC) | issuer `GB23CQOBHS63QTTHUD3GGO4VBHJAZZDOQO52SEEX3DYK7QI5PIXCU5JE` |

The exact wasm deployed is committed in [`deployments/wasm/`](deployments/wasm) with [`SHA256SUMS`](deployments/wasm/SHA256SUMS). To check it against the chain:

```
stellar contract fetch --id CBAELAFAM5K5NQGQEFGYG4BBYPNZDOY4I2WZMJACQHSVU7E65XZNA2GA --network testnet -o escrow.wasm && sha256sum escrow.wasm
```

Accounts: admin `GDC5YIQB…E6G4OUAM`, arbiter `GC4CKVKY…ZJHBS2QR`, anchor (SEP-24 funder, relayer, faucet) `GBNN5DZ4…MTHZSFOUSZ`, SEP-10 signing key `GCSWQ6UK…5GBQKEMX4`. Full addresses are in [`deployments/testnet.json`](deployments/testnet.json).

## Transactions you can check

These are from `npm run demo`, as recorded in [`deployments/demo-run.json`](deployments/demo-run.json). Each hash links to stellar.expert.

**Happy path:** 200 USDC cash-out with Amara (Verified, 2,500 bond).

| Step | Tx |
|---|---|
| `open_trade` #1, 200 USDC into escrow | [`a609f1dd…`](https://stellar.expert/explorer/testnet/tx/a609f1dd36d8dd9af5fe16e3384d8f0e41bb7a04311b09bd2bd5a88d3b35e1da) |
| `accept` | [`728ef9af…`](https://stellar.expert/explorer/testnet/tx/728ef9af6f8efc584eb5ce29e82a7ce4709a53458cd1165080c569d0bc34bd7f) |
| `mark_sent` with the hash of the bank reference | [`734da49c…`](https://stellar.expert/explorer/testnet/tx/734da49cfd8fd3d4e511be6bd98877f00665fa7f45c3d67693ad30c13b8d8d6c) |
| `release`: the user's signed auth entry, submitted by the relayer | [`44dbb04b…`](https://stellar.expert/explorer/testnet/tx/44dbb04b118f7738d442edde8b4ae423df35511e6348b4a32932465bf09abbd6) |

**Cheating agent:** Jon accepts 100 USDC and never pays, and his bond is slashed.

| Step | Tx |
|---|---|
| `open_trade` #2 | [`a881f558…`](https://stellar.expert/explorer/testnet/tx/a881f5582589879df25897785e3af97add06b0fa9b16709a2a11a882322f1939) |
| `accept` | [`2e79b706…`](https://stellar.expert/explorer/testnet/tx/2e79b70618309bcc9c3372a6e5c5a774c017e27ae7800eafec2e17d3e4cc2a78) |
| `open_dispute` with the evidence hash | [`fc44a657…`](https://stellar.expert/explorer/testnet/tx/fc44a6570e54322c7b22396e4a660bd3d85f0973048846859209fea814a9ccec) |
| `rule` (user wins): escrow refunded and 100 USDC slashed to the user. Jon's bond went 3,200 → 3,100 | [`27740f9e…`](https://stellar.expert/explorer/testnet/tx/27740f9e53cb1548fc09d625ebb868685dc27efef482bfba3f7d59eb0c84c10c) |

**Timeout:** Lena accepts 25 USDC on a 60-second window and lets it lapse. An early refund is refused; after the deadline anyone can refund.

| Step | Tx |
|---|---|
| `open_trade` #3 | [`d8aafa8a…`](https://stellar.expert/explorer/testnet/tx/d8aafa8a20fca7f287e969bef003fb52eb30c0f152e0cb46e4584e1583fba50a) |
| `refund_after_deadline` | [`e1d8edb4…`](https://stellar.expert/explorer/testnet/tx/e1d8edb43082ac572a0d2d3de33178192c89f4776ccf1184a27ca05a7bb09870) |

**Bond too small:** opening 6,000 USDC with Ravi (5,000 bond) fails in simulation with `InsufficientFreeBond`. Opening 600 USDC with Kofi (Basic tier) fails with `OverTierLimit`.

**Deployment:** USDC SAC [`239963da…`](https://stellar.expert/explorer/testnet/tx/239963dad6bc22f6f63fbee595ec74f06279b434462eede70c96f68134043618). Contract creates: registry [`c4625889…`](https://stellar.expert/explorer/testnet/tx/c4625889f667bbb352a291cf132d203c7213de4740bbb7d57bbf02f1d862691f), escrow [`27422245…`](https://stellar.expert/explorer/testnet/tx/27422245eb078ad7b55aca94cb670f0701c079df24e8066c49b51855e8283c8b), disputes [`06a6c44c…`](https://stellar.expert/explorer/testnet/tx/06a6c44c58c00432644f5399e20979b8e2247c993ea9ae2588de2f733981f5ab). Wiring: [`611c86b6…`](https://stellar.expert/explorer/testnet/tx/611c86b67ea03de86f2873e2b9a9a9a9138183fc7c55d18bbd0a5b39681e34a1) and [`50b9fefd…`](https://stellar.expert/explorer/testnet/tx/50b9fefd46cc6594bd93e9eadd1c9ec598890263e80a3bf35820555a5697336a). Seeding the five agents is in [`deployments/seed-txs.json`](deployments/seed-txs.json).

## Setup in under 5 minutes

You need Node 22 and npm. No Rust is needed: the deploy script uses the committed wasm unless you rebuild it. On a fresh clone we timed install 8 s (warm npm cache), deploy 75 s, seed 150 s and build 5 s.

```bash
git clone https://github.com/ezekiel6262/openanchor && cd openanchor
npm install                 # under a minute
npm run deploy              # ~1 min: Friendbot-funds new keys, deploys USDC + the 3 contracts, writes deployments/testnet.json
npm run seed                # ~2.5 min: a demo user and 5 bonded agents (Lagos and Accra)
npm run demo                # optional, ~2 min: every flow above, with hashes
npm run build && npm start  # app + anchor on http://localhost:3000
```

Open <http://localhost:3000> for the landing page, or <http://localhost:3000/app> for the app. Create a wallet with a passkey (or connect Freighter). Onboarding funds it with Friendbot XLM, adds a USDC trustline and drips 500 test USDC. From there, cash out to an agent and watch the seeded bot agent accept and pay. The dispute console is at `/app/arbiter`, with token `demo-arbiter`.

`npm run deploy` creates **your own** deployment, with keys in `.data/keys.json` (gitignored). `deployments/testnet.json` records the reference deployment above. Restore it with `git checkout deployments/` if you want to compare.

To rebuild the contracts you need Rust and [stellar-cli](https://developers.stellar.org/docs/tools/cli) 30+: `npm run build:contracts`.

Other commands:

| Command | What it does |
|---|---|
| `npm run dev` | Server and Next dev mode with reload |
| `npm test` | Contract tests, shared package tests and anchor server tests |
| `npm run typecheck` | `tsc` across every workspace |
| `npm run -w scripts sep24 -- http://localhost:3000 50` | A separate wallet does a full SEP-24 withdrawal: toml → SEP-10 → interactive → pay with memo → confirm |
| `npm run -w scripts sep24 -- http://localhost:3000 50 --hosted` | The same, but you click through the hosted page yourself |
| `SERVE_APP=0 npm start` | Anchor API only |

## What's on-chain vs off-chain

| On-chain (Soroban, testnet) | Off-chain (anchor server) |
|---|---|
| Agent registration, profile flags, fee, online status, tier | Display profile: initials, city, reviews, bio |
| Bonds: deposit, lock per trade, unbond after 7 days, withdraw | Matching and sorting agents for a request |
| Escrow of every trade's USDC, deadlines, refunds | SEP-1/10/24/38 endpoints and the hosted SEP-24 page |
| Release only with the funder's signature (the QR auth entry) | Holding the signed QR auth entry for 5 min under a 6-digit code |
| Receipt hash from `mark_sent`, evidence hashes, rulings | Evidence text and files themselves, chat, ratings |
| Slashing and reputation counters, which can't be reset | Indexer cache of contract state, the keeper that calls `refund_after_deadline` |

Simulated on testnet, stated plainly:

- **Fiat never moves.** "Bank transfer", "mobile money" and "cash meetup" are labels, and the transfer reference an agent enters is a string we hash. A production version would verify payouts, for example through mobile-money APIs or zkTLS proofs of a bank page.
- **Seeded agents are bots.** Amara, Lena, Ravi and Kofi behave honestly: they accept, "pay", and mark sent. Jon is configured to never pay, to show slashing. Agents you register yourself in Agent mode are fully manual.
- **The arbiter is one testnet key**, behind the token `demo-arbiter`, so judges can rule disputes. Its rule is written in the console: no payment proof by the deadline means the user wins.
- **Test USDC** is our own asset with its own SAC, not Circle's testnet USDC, so the faucet can drip it.
- **SEP-24 funder model.** For third-party wallets the anchor account is the escrow funder and signs releases when the user confirms on the hosted page. The trade, bond lock and slashing are the same as in the native app.
- **Passkey wallet.** A local ed25519 key is AES-encrypted with a key derived from the WebAuthn PRF extension. Without PRF support, the passkey only gates unlocking the stored key. The roadmap is a secp256r1 smart-wallet contract so the passkey signs directly.

## Testing with a real SEP-24 wallet

The [SDF demo wallet](https://demo-wallet.stellar.org) needs a public **https** home domain:

1. Host the server (see [Hosting](#hosting)) with `PUBLIC_URL=https://your-domain`.
2. In the demo wallet: switch to testnet, create an account, then **Add asset**: code `USDC`, home domain `your-domain`. Add the trustline.
3. Get test USDC: `curl -X POST https://your-domain/api/faucet -H 'content-type: application/json' -d '{"address":"G..."}'`
4. Choose **SEP-24 Withdraw**. The hosted page opens in a popup. Pick an agent, let the wallet send the payment, and tap **I've received the money**.

For a local run without a domain, `npm run -w scripts sep24` performs exactly what a wallet does: it fetches stellar.toml, signs the SEP-10 challenge, opens the interactive flow, pays with the memo, and polls `/transaction` until the trade completes.

## Tests

```
npm test
```

- **Contracts (26 tests, `contracts/tests/tests/flows.rs`)**, real token contracts, auth recorded:
  - happy cash-out; release must be signed by the user; double release; happy cash-in; cash-in must be funded by the agent
  - **bond too small**; open trades use up free bond; tier limits; offline agents
  - **timeout refund**; no refund after `mark_sent`; unpaid cash-in expiry
  - **dispute won** (refund + slash), **dispute lost**, cash-in dispute, party checks, evidence window, no dispute on finished trades
  - unbonding can't dodge a slash; slash reaches unbonding funds; operator-only entry points; reputation counters; anchor-funded cash-out refund/dispute/release
- **Shared package (4 tests):** amount math, method flags, contract error decoding.
- **Anchor server (12 tests, `anchor-server/test/server.test.ts`):** stellar.toml; SEP-10 challenge validity, a signed login, and rejected unsigned or wrongly signed challenges; SEP-24 auth, the interactive withdraw flow, view-token checks, refusing an agent whose bond is too small, per-user isolation; matching filters and sorts; SEP-38 info, price and validation.

Every flow was also run on testnet through the web app in Chromium:
- passkey wallet → cash out → QR release
- cheating agent → dispute → arbiter → slash
- cash in
- a newly registered agent serving a trade
- a SEP-24 withdrawal from a separate wallet

## Repository layout

```
contracts/          Soroban workspace: registry, escrow, disputes, tests (soroban-sdk 30.1)
anchor-server/      Express: SEP-1/10/24/38, /api, indexer, keeper, demo agent bots; serves the app too
app/                Next.js 16 app: landing page, wallet app (11 designed screens), SEP-24 hosted page
packages/shared/    Typed contract clients, signing helpers, amounts, FX quotes (used by all three)
scripts/            deploy, seed, demo, sep24-wallet, print-env
deployments/        testnet.json (ids, accounts, txs), agent profiles, demo run, deployed wasm
```

## Hosting

### Vercel (one project: app, API and SEP endpoints)

The Express anchor also runs inside the Next.js app, behind a catch-all route (`app/src/app/anchor/[...path]`). `next.config.mjs` rewrites `/api`, `/auth`, `/sep24`, `/sep38`, `/.well-known` and `/health` to it, so one deployment is the whole anchor.

- **State** lives in one private Vercel Blob document (`openanchor/store.json`), written with conditional writes and merged per record, so concurrent function instances don't lose each other's changes. Evidence files sit in their own blobs.
- **Background work** (indexing, bot agents, SEP-24 payment watching, deposit payouts) runs right after each response. Wallets and the app poll while a trade is in flight, so bots react within a few seconds while someone is watching. A daily cron (`app/vercel.json` → `/api/cron`) is the backstop.

Setup:

1. Import the repo in Vercel with **Root Directory `app`**. The framework is Next.js; the install command comes from `app/vercel.json`.
2. Create a **Blob store** (Storage → Blob, private) and connect it to the project. This sets `BLOB_STORE_ID`, and the functions sign in to the store with Vercel's OIDC token. A `BLOB_READ_WRITE_TOKEN` works too.
3. Add the secrets as environment variables: `npm run -w scripts print-env -- https://your-project.vercel.app`. `PUBLIC_URL` is optional on Vercel, because the production domain is picked up automatically.
4. Deploy, then run `npm run -w scripts sep24 -- https://your-project.vercel.app` (add `--deposit` for a cash-in).

Hobby plan notes:

- Blob operations are metered: reads are throttled and the store is written only when something changed.
- Cron runs at most daily.

### Any container host

The same server runs as one long-lived Node process, with timers in place of the request-driven ticks and a JSON file in `DATA_DIR`:

```bash
docker build -t openanchor .
npm run -w scripts print-env -- https://your-domain > .env.host   # testnet keys from .data/keys.json
docker run -p 3000:3000 -v openanchor-data:/data --env-file .env.host openanchor
```

`print-env` outputs:

- `PUBLIC_URL`
- `ANCHOR_SECRET`
- `SEP10_SECRET`
- `ARBITER_SECRET`
- `JWT_SECRET`
- `BOT_AGENT_SECRETS`
- `ARBITER_TOKEN`

Put them in your host's secret settings.

Useful knobs:

- `BOT_DELAY_MS`: how long the bot agents wait before acting (default 4000)
- `AGENT_BOT=0`
- `FAUCET_AMOUNT`
- `HOME_DOMAIN`
- `CRON_SECRET`: Vercel sends it to the cron route

## Limits and roadmap

**This is unaudited, testnet-only code.** Don't use it with real funds.

- **Verifiable fiat legs:** zkTLS or mobile-money API attestations in `mark_sent`, so most disputes resolve automatically.
- **Community arbiters:** a staked arbiter set chosen per dispute, with appeals, replacing the single testnet key.
- **Passkey smart wallets:** secp256r1 signer contracts, so the passkey itself authorizes `release`.
- **SEP-12 KYC** to set the Verified tier automatically.
- **SEP-31** cross-border payouts through the same agent network.
- Per-corridor FX from live market data instead of reference rates.
