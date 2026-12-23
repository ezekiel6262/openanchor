# OpenAnchor

**Anyone can be an anchor.** Where Stellar's USDC matters most, money moves through people: shopkeepers, kiosk owners, mobile-money agents and local traders. OpenAnchor turns them into **bonded cash agents** on Stellar. Before taking anyone's money, an agent locks a USDC bond in a Soroban contract, and loses it if they cheat.

| A cash agent offers | What happens | How the user is protected |
|---|---|---|
| **Cash out** | USDC to local money: cash in hand, or a payout to any bank or mobile-money account | Soroban escrow and the agent's bond |
| **Cash in** | Local money to USDC | Soroban escrow, funded by the agent |
| **Cash point** | The agent's shop, kiosk or stall, with its area and hours | Only agents with a cash point are offered for cash meetups |
| **Payments** | The agent, or any shop, charges a local price with a signed SEP-7 QR; the customer pays USDC from any Stellar wallet | The signature is checked against stellar.toml; both sides get a receipt |

An agent can only take trades their free bond covers. If an agent cheats and loses the dispute, the bond pays the user back.

**Who it's for:**
- **People who hold USDC on Stellar** and need local money, or the other way round, where there's no licensed anchor nearby.
- **People who already move money for others:** shopkeepers, kiosk owners, mobile-money agents and traders, who can earn fees as cash agents.
- **Stellar wallets** that want cash-in and cash-out for their users by adding one home domain.

To any Stellar wallet the whole network looks like **one anchor**. It speaks SEP-1, SEP-10, SEP-24, SEP-38 and SEP-7, so a wallet adds one home domain and its users can reach every agent behind it, or pay any agent by scanning its QR.

**Demo video (2:04):** https://youtu.be/WS2KJUJopLY

**Live on testnet:** https://openanchor.vercel.app. The app, the API and the anchor (stellar.toml at https://openanchor.vercel.app/.well-known/stellar.toml) are one deployment. Any SEP-24 wallet on testnet can use `openanchor.vercel.app` as its home domain.

Built for **Stellar Hacks: Full Orbit**. Everything on the site is live: Circle's testnet USDC, real Soroban contracts, live exchange rates, and only agents who registered and locked a bond themselves. There are no bot agents, no seeded data and no faucet. New wallets buy USDC with testnet XLM on the Stellar DEX. The one thing a testnet can't do is move fiat, so the bank or cash leg is between the user and the agent (see [What's on-chain vs off-chain](#whats-on-chain-vs-off-chain)).

---

## Contents

- [How it works](#how-it-works)
- [Contracts on testnet](#contracts-on-testnet)
- [Live trades you can check](#live-trades-you-can-check)
- [How to run](#how-to-run)
- [What's on-chain vs off-chain](#whats-on-chain-vs-off-chain)
- [Network fees](#network-fees)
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

**Cash meetups and cash points:** an agent who pays out in cash publishes a **cash point**: the shop, kiosk or stall where users find them, with the area and opening hours. Only agents with a cash point are listed when a user picks "Cash meetup", and the cash point shows on the agent's card, its profile and the trade screen ("Meet at"). The agent saves it with a SEP-10 sign-in: the wallet signs a challenge transaction, which is never submitted and costs nothing. At the counter, the user counts the notes, then shows the release QR code; the agent scans it to collect the USDC. The USDC stays in escrow until the user has the cash in hand.

**Payments (SEP-7):** any wallet can take payments, agent or not. On **Charge**, the merchant types a price in local money; the anchor prices it in USDC at the live rate (held 15 minutes) and returns a `web+stellar:pay` request with a unique memo, signed with the key `stellar.toml` publishes as `URI_REQUEST_SIGNING_KEY`. The merchant shows it as a QR code. The customer pays it from OpenAnchor (**Scan**, or **Pay** with a pasted link; the app checks the signature against the origin's `stellar.toml` first) or from any SEP-7 wallet. The USDC goes straight to the merchant: no escrow and nothing held by OpenAnchor. The anchor marks the charge paid when Horizon shows a USDC payment to the merchant with that memo, and the merchant's screen turns green. Each sale gets a receipt page (`/app/sale/<id>`) that both sides can open and share: shop, item, local price, USDC paid, rate, time, memo and the payment on the ledger. After paying, the customer's app asks the anchor to record the charge by its memo, so the sale is recorded even if the shop's screen was closed; purchases and sales are listed in Activity. OpenAnchor can also register as the browser's `web+stellar:` handler. For bigger purchases where the customer wants protection, the escrow flow above works the same with goods instead of cash.

**Cash in (local money → USDC):** the same flow in reverse. The agent locks their own USDC in escrow for the user, the user hands over the cash, and the agent signs the release. If the user never pays, the trade expires and the agent is not blamed.

**Disputes:** the user, agent or funder can `open_dispute`, which freezes the escrow. Both sides `submit_evidence`; only hashes go on-chain, and the text and files stay on the server. The arbiter then calls `rule`:

| Ruling | Escrow | Bond | Reputation |
|---|---|---|---|
| User wins | refunded to the user | **the trade amount is slashed from the bond to the user**, taken from the active bond first, then from funds still unbonding | `disputes_lost += 1` |
| Agent wins | released to the agent | untouched | `disputes_won += 1` |

Unbonding takes 7 days, so an agent can't pull their bond out right before a dispute lands.

**Third-party wallets (SEP-24):** a wallet calls `/sep24/transactions/withdraw/interactive` and opens our hosted page. There the user picks the amount, currency, method and agent. The wallet then pays the anchor account with a memo, and the anchor opens the escrow as funder. When the user confirms on the hosted page, the anchor signs the release. A dispute opened there is filed by the anchor on the user's behalf. Deposits work the same way, with the agent as funder. `scripts/sep24-wallet.ts` runs this flow as an independent wallet would.

**Tiers:** new agents are Basic, with trades up to 500 USDC. Verified agents (set by the operator) can take up to 10,000. Either way, a trade must fit in the agent's free bond.

### Screens (the live site, Chromium at 390 px)

Captured on https://openanchor.vercel.app on 22 Dec 2026: a new passkey user and a registered agent, each in their own browser.

Onboarding: a passkey wallet, Friendbot XLM, the Circle USDC trustline and a DEX swap.
![Onboarding](docs/screens/onboarding.png)

Cash out at the live NGN rate: amount, agents whose bond covers it, agent profile, trade in escrow.
![Cash out](docs/screens/cash-out-1.png)

The agent has paid: passkey-signed release code, receipt, activity.
![Release and receipt](docs/screens/cash-out-2.png)

A dispute: evidence, the frozen escrow, the arbiter console, and the ruling that refunded the user and slashed the bond.
![Dispute](docs/screens/dispute.png)

The SEP-24 hosted page a third-party wallet opens, from amount to completion.
![SEP-24](docs/screens/sep24-hosted.png)

Agent mode: register with a bond, a request comes in, accept and enter the transfer reference, back to waiting.
![Agent mode](docs/screens/agent-mode.png)

## Contracts on testnet

| Contract | ID | wasm sha256 |
|---|---|---|
| Registry | [`CAUDGFBOCNHG6QO7EXKT23T36KMZUGJCJ44KOI63TZZM726C5KKSZCHU`](https://stellar.expert/explorer/testnet/contract/CAUDGFBOCNHG6QO7EXKT23T36KMZUGJCJ44KOI63TZZM726C5KKSZCHU) | `68e2452d…e215fe` |
| Escrow | [`CDY25RLLDYI2HOXGCU5SSRDGGVOJEY5X4OQ4S4JFUPJZPXPXLSYR5D7R`](https://stellar.expert/explorer/testnet/contract/CDY25RLLDYI2HOXGCU5SSRDGGVOJEY5X4OQ4S4JFUPJZPXPXLSYR5D7R) | `c7be566c…b647d5` |
| Disputes | [`CD62IAMFGZDDGD7RM2IYQXLEC2LGJSFVZYF3PGB4APCLOO52FUC2HWVN`](https://stellar.expert/explorer/testnet/contract/CD62IAMFGZDDGD7RM2IYQXLEC2LGJSFVZYF3PGB4APCLOO52FUC2HWVN) | `597e8ef8…7bd7d6` |
| USDC by Circle (testnet SAC) | [`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`](https://stellar.expert/explorer/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA) | issuer [`GBBD47IF…H3ZLLFLA5`](https://stellar.expert/explorer/testnet/asset/USDC-GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5) |

The exact wasm deployed is committed in [`deployments/wasm/`](deployments/wasm) with [`SHA256SUMS`](deployments/wasm/SHA256SUMS). To check it against the chain:

```
stellar contract fetch --id CDY25RLLDYI2HOXGCU5SSRDGGVOJEY5X4OQ4S4JFUPJZPXPXLSYR5D7R --network testnet -o escrow.wasm && sha256sum escrow.wasm
```

Accounts: admin `GDC5YIQB…E6G4OUAM`, arbiter `GC4CKVKY…ZJHBS2QR`, anchor (SEP-24 funder, relayer, keeper) `GBNN5DZ4…MTHZSFOUSZ`, SEP-10 signing key `GCSWQ6UK…5GBQKEMX4`. Full addresses are in [`deployments/testnet.json`](deployments/testnet.json).

## Live trades you can check

Real trades on the live site, run on 22 Dec 2026. A registered agent ("OpenAnchor QA", 300 USDC bond) worked from Agent mode in its own browser. New wallets created with a passkey bought their USDC on the DEX. Each hash links to stellar.expert.

**Onboarding:** a new wallet swaps 500 XLM for 1,067.28 Circle USDC on the testnet DEX: [`a4ee7571…`](https://stellar.expert/explorer/testnet/tx/a4ee7571ccdba3bdda7f2071848b9cda98ae11c4711ac069290b6e7926fb850c).

**Cash out in the app** (trade #7, 25 USDC → 34,468.39 NGN at the live rate):

| Step | Tx |
|---|---|
| `open_trade`: 25 USDC into escrow, 25 of the agent's bond locked | [`bb3ca79b…`](https://stellar.expert/explorer/testnet/tx/bb3ca79b6712070a00dbb5dd6cac7c3ed25d3917938a1f20f560d69159974a8a) |
| `accept` by the agent | [`5f7ebf14…`](https://stellar.expert/explorer/testnet/tx/5f7ebf14c7bd9e05e891767ef133706a1103de17eb2d45ee61f23e82e0527d37) |
| `release`: the user's passkey-signed auth entry, relayed | [`f7efb433…`](https://stellar.expert/explorer/testnet/tx/f7efb4336cccc6655de67c6c4309682226fcb1a98cd099e6894cf580c0eae680) |

**Cash meetup at a cash point** (trade #18, 25 USDC → 34,468.39 NGN in cash; the one in the demo video). The agent "Zek's Kiosk" published its cash point (Kiosk 4, Computer Village, Ikeja), the user chose "Cash meetup", and the agent scanned the user's release code at the counter:

| Step | Tx |
|---|---|
| `open_trade` | [`d22453fd…`](https://stellar.expert/explorer/testnet/tx/d22453fda84339a93164e9a813d656383faa00f8fbbb41ee7d2e595c3a2c6a33) |
| `accept` | [`eb27029a…`](https://stellar.expert/explorer/testnet/tx/eb27029a8866c17e812be84c17dafac0b2a39a094c4411f32a77744761ae4e22) |
| `mark_sent` with the hash of the cash receipt number | [`2b3f9d43…`](https://stellar.expert/explorer/testnet/tx/2b3f9d43ef4e8a45f7c9e02194e67e1a544906a33545651a213f447ab04f4ed6) |
| `release`: the user's passkey-signed code, scanned and relayed by the agent | [`f2c14110…`](https://stellar.expert/explorer/testnet/tx/f2c14110c047c5bdd56eacbd68ccdef600a03a0830bfea162e4dc7668d9048ad) |

The same agent then took trade #19 and went quiet; the user won the dispute and 10 USDC was slashed from its bond ([ruling `7de7ad46…`](https://stellar.expert/explorer/testnet/tx/7de7ad4627d4be2b659d1860d475af8bd31930a263e2877bba17c40e7ef839e2)).

**Point of sale**, three live charges:

- From the app: "Mama Put Kitchen" charged NGN 3,500.00 for "Jollof rice and chicken" = 2.5233 USDC at 1,387.06 NGN/USDC; the customer paid from the Pay screen after it verified the request ([`96dcea04…`](https://stellar.expert/explorer/testnet/tx/96dcea04c769d3d8a0608352b0d9a2607d938e5c0fd74f0b6b43fc55e9b2cc9b)).
- From an outside wallet (`npm run -w scripts pos -- https://openanchor.vercel.app`): NGN 2,000.00 = 1.4419009 USDC, signature checked against the live `stellar.toml`, paid with only the link ([`3ad20e28…`](https://stellar.expert/explorer/testnet/tx/3ad20e282a9082403f2bb79740ed808686f8852dbfab7724e34d52f4c6a5e23b)).
- With the shop's screen closed: "Chidi Phone Repairs" charged NGN 15,000.00 for "Screen replacement" = 10.8143 USDC; the customer's app recorded the sale by its memo and opened the receipt ([`c360fb2d…`](https://stellar.expert/explorer/testnet/tx/c360fb2df7b309d18614770739c204be929a37cfa27adfc3ceb7807a8c28a9e8), [receipt](https://openanchor.vercel.app/app/sale/8f57ab4929cef899)).

**SEP-24 withdrawal from a separate wallet** (trade #9, 20 USDC):

| Step | Tx |
|---|---|
| Wallet pays the anchor with the memo | [`b61595d4…`](https://stellar.expert/explorer/testnet/tx/b61595d45641f000bc499c8187333c6d3d92a1e2778803d7d891e5f4d7e3b2a8) |
| `open_trade` with the anchor as funder | [`b839b66c…`](https://stellar.expert/explorer/testnet/tx/b839b66c19fdeb06b88b52d8cc9c1fe72a6e2d5e58f61ed45911acde037bdab5) |
| `accept` | [`f1ba9f64…`](https://stellar.expert/explorer/testnet/tx/f1ba9f644f112e72d248ed9763051e0e5eab6d3239a41931febe5ebea4f8e003) |
| `mark_sent` with the hash of the agent's transfer reference | [`477cdff2…`](https://stellar.expert/explorer/testnet/tx/477cdff2a8dab0b460622c5401e9b5b19431bdf12e33ae5bb53dd364a8b05ddb) |
| `release` once the user confirmed on the hosted page | [`84d0af29…`](https://stellar.expert/explorer/testnet/tx/84d0af29c0d5fdc29acfa7b362a2a4bd0d2a5bb6ec559eedccc8207ae57c9cb4) |

**SEP-24 deposit** (trade #10, 15 USDC for 20,930.70 NGN cash): the agent locked its own USDC for the wallet, then released it after counting the cash: [`8436479c…`](https://stellar.expert/explorer/testnet/tx/8436479c2a501f110bca2be67fbf0ae141499e84cdfbd8c6d331c5b03308b43f).

**Dispute, user wins** (trade #8, 10 USDC): the agent accepted but the user disputed before paying out.

| Step | Tx |
|---|---|
| `open_trade` | [`c2414b46…`](https://stellar.expert/explorer/testnet/tx/c2414b46a7ee5e9e6fd1f1d487e59d7f19d5befc1432f7192dd7ce82ea2f81ce) |
| `accept` | [`325eda24…`](https://stellar.expert/explorer/testnet/tx/325eda24f960ce1f03c3a160725ce4c853f9a9c8f4eb2c970c5a5cf1953e87b8) |
| `open_dispute` with the evidence hash | [`78773ad6…`](https://stellar.expert/explorer/testnet/tx/78773ad65d2801df543b4fc301908eb40206ab63d86fd302d9ed1fde69cdb559) |
| `rule` (user wins): escrow refunded and 10 USDC slashed from the bond to the user | [`4b895936…`](https://stellar.expert/explorer/testnet/tx/4b895936165d8163cd6238b26078f3bd2619f733d413d21fdfba02b4590a3997) |

**Dispute, agent wins** (trade #6): the agent paid and marked it sent ([`7dd398f8…`](https://stellar.expert/explorer/testnet/tx/7dd398f81c4679ec6f45a0ac5e0550ee20b685e567ddcd5b485d1d05ef231f62)), but the user never confirmed. The agent opened a dispute from Agent mode ([`bf7053bd…`](https://stellar.expert/explorer/testnet/tx/bf7053bd519a228e232182648710380f1cd77516e384ab5a1c4cd37091f1ce58)), and the ruling released the escrow to the agent and unlocked its bond ([`1a52f62e…`](https://stellar.expert/explorer/testnet/tx/1a52f62e3d3d070fe2e25ee65f0d06aa84984cdefd2fb196282bd0d6ef089741)).

The rule that an agent can't take a trade bigger than its free bond (`InsufficientFreeBond`, `OverTierLimit`) is enforced by the contract and covered by the contract tests below.

## How to run

**No setup:** the whole thing is live at <https://openanchor.vercel.app> (app at <https://openanchor.vercel.app/app>).

**Locally:** you need Node 22 and npm. No Rust, no accounts and no environment variables: the first run creates its own testnet keys with Friendbot and deploys its own copy of the three contracts from the committed wasm.

```bash
git clone https://github.com/ezekiel6262/openanchor && cd openanchor
npm install
npm run demo        # first run: deploys the contracts (~1 min), then builds and starts on http://localhost:3000
```

`npm run demo` is `npm run deploy` (only if `.data/keys.json` doesn't exist yet), then `npm run build && npm start`.

**Environment variables:** none are needed to run locally; the server reads the keys `npm run deploy` writes to `.data/keys.json` (gitignored). For hosting, the variables are listed under [Hosting](#hosting); `npm run -w scripts print-env` prints them. Optional: `PORT` (default 3000), `DATA_DIR`, `FX_FEED_URL`.

**What's real and what isn't:** everything on Stellar is real (contracts, USDC, bonds, escrow, slashing). The fiat leg can't be on a testnet, so the bank, mobile-money or cash payment happens between the user and the agent, outside the app. Disputes are ruled by one testnet arbiter key. See [What's on-chain vs off-chain](#whats-on-chain-vs-off-chain) and [Limits and roadmap](#limits-and-roadmap).

Open <http://localhost:3000> for the landing page, or <http://localhost:3000/app> for the app. Create a wallet with a passkey (or a browser wallet). Onboarding funds it with Friendbot XLM, adds the Circle USDC trustline, and swaps 1,000 XLM for USDC on the testnet DEX (about 2,100 USDC). To trade you need an agent: open **Agent mode** in a second browser profile, register and lock a bond, and that profile serves the first profile's cash-outs. More USDC: <https://faucet.circle.com> (Stellar testnet).

The dispute console is at `/app/arbiter`. Its token is the random `arbiter_token` that `npm run deploy` writes to `.data/keys.json`.

`npm run deploy` creates **your own** deployment, with keys in `.data/keys.json` (gitignored). `deployments/testnet.json` records the reference deployment above. Restore it with `git checkout deployments/` if you want to compare.

To rebuild the contracts you need Rust and [stellar-cli](https://developers.stellar.org/docs/tools/cli) 30+: `npm run build:contracts`.

Other commands:

| Command | What it does |
|---|---|
| `npm run dev` | Server and Next dev mode with reload |
| `npm test` | Contract tests, shared package tests and anchor server tests |
| `npm run typecheck` | `tsc` across every workspace |
| `npm run -w scripts sep24 -- http://localhost:3000 50` | A separate wallet does a full SEP-24 withdrawal: toml → SEP-10 → interactive → pay with memo → confirm. An agent has to accept and pay from Agent mode; `--agent G…` picks which one |
| `npm run -w scripts sep24 -- http://localhost:3000 50 --deposit` | The same for a cash-in: the agent locks USDC in escrow and releases it once they have the cash |
| `npm run -w scripts sep24 -- http://localhost:3000 50 --hosted` | Click through the hosted page yourself |
| `SERVE_APP=0 npm start` | Anchor API only |

## What's on-chain vs off-chain

| On-chain (Soroban, testnet) | Off-chain (anchor server) |
|---|---|
| Agent registration, profile flags, fee, online status, tier | Display profile: initials, cash point (place, area, hours), ratings |
| Bonds: deposit, lock per trade, unbond after 7 days, withdraw | Matching and sorting agents for a request |
| Escrow of every trade's USDC, deadlines, refunds | SEP-1/10/24/38 endpoints and the hosted SEP-24 page |
| Release only with the funder's signature (the QR auth entry) | Holding the signed QR auth entry for 5 min under a 6-digit code |
| Receipt hash from `mark_sent`, evidence hashes, rulings | Evidence text and files themselves, chat, ratings |
| Slashing and reputation counters, which can't be reset | Indexer cache of contract state, the keeper that calls `refund_after_deadline` |

What is real and what isn't, stated plainly:

- **Real:** Circle's testnet USDC, every contract call, every bond, escrow, slash and refund, the agents (people who registered in Agent mode), SEP-10 logins, and exchange rates from a live feed ([open.er-api.com](https://open.er-api.com), refreshed every 30 minutes; no quote is given without one).
- **The fiat leg is between the user and the agent.** "Bank transfer", "mobile money" and "cash meetup" are what the agent promises; OpenAnchor sees only the hash of the agent's transfer reference and the user's signed release. A production version would add verified payouts, for example mobile-money APIs or zkTLS proofs of a bank page.
- **The arbiter is one key**, held by the server and used by whoever has the arbiter token (a random secret, not published). Its rule is written in the console: no payment proof by the deadline means the user wins.
- **SEP-24 funder model.** For third-party wallets the anchor account is the escrow funder and signs releases when the user confirms on the hosted page. The trade, bond lock and slashing are the same as in the native app.
- **Passkey wallet.** A local ed25519 key is AES-encrypted with a key derived from the WebAuthn PRF extension. Without PRF support, the passkey only gates unlocking the stored key. The roadmap is a secp256r1 smart-wallet contract so the passkey signs directly.

## Network fees

Measured on the cash-meetup trade #18 (25 USDC), 22 Dec 2026:

| Call | Fee charged | Of which rent |
|---|---|---|
| `open_trade` | [68.90 XLM](https://stellar.expert/explorer/testnet/tx/d22453fda84339a93164e9a813d656383faa00f8fbbb41ee7d2e595c3a2c6a33) | 68.897 XLM |
| `accept` | [0.0005 XLM](https://stellar.expert/explorer/testnet/tx/eb27029a8866c17e812be84c17dafac0b2a39a094c4411f32a77744761ae4e22) | — |
| `mark_sent` | [4.05 XLM](https://stellar.expert/explorer/testnet/tx/2b3f9d43ef4e8a45f7c9e02194e67e1a544906a33545651a213f447ab04f4ed6) | 4.053 XLM |
| `release` | [0.0075 XLM](https://stellar.expert/explorer/testnet/tx/f2c14110c047c5bdd56eacbd68ccdef600a03a0830bfea162e4dc7668d9048ad) | — |
| Point-of-sale payment (classic USDC payment) | [0.00001 XLM](https://stellar.expert/explorer/testnet/tx/96dcea04c769d3d8a0608352b0d9a2607d938e5c0fd74f0b6b43fc55e9b2cc9b) | — |

**Nearly all of it is rent, and testnet rent is unusually expensive right now.** Soroban charges rent up front to keep contract data on the ledger, priced per KB per ledger. Above a network's storage target, the price grows steeply:

| | Live Soroban state | Target | Rent price per KB (stroops) |
|---|---|---|---|
| Testnet | 7.17 GB | 7.0 GB (over by 2.5%) | ≈ 3,370,000 |
| Mainnet | 1.66 GB | 3.0 GB | 1,000 (the floor) |

(State sizes and settings read from each network's config entries with `getLedgerEntries`, 22 Dec 2026.)

Opening a trade creates one 640-byte trade record. The contract keeps it alive for 30 days, and `mark_sent` pays the rent for the receipt hash it adds. At mainnet prices, with mainnet's 120-day minimum lifetime for new data, the same record costs about 0.1 XLM. So the estimate for a whole trade on mainnet is **about 0.1 XLM**, with the contracts as they are. Computation and the other ledger writes cost under 0.01 XLM on both networks.

Testnet XLM is free from Friendbot, so the high testnet rent costs nothing real. The fees are kept as they are, so every transaction on this page is a normal, unsubsidized one.

## Testing with a real SEP-24 wallet

The [SDF demo wallet](https://demo-wallet.stellar.org) needs a public **https** home domain:

1. Host the server (see [Hosting](#hosting)) with `PUBLIC_URL=https://your-domain`.
2. In the demo wallet: switch to testnet, create an account, then **Add asset**: code `USDC`, home domain `your-domain`. Add the trustline.
3. Get USDC from <https://faucet.circle.com> (Stellar testnet), or swap XLM for it on the testnet DEX.
4. Choose **SEP-24 Withdraw**. The hosted page opens in a popup. Pick an agent, let the wallet send the payment, and tap **I've received the money** once the agent has paid you.

For a local run without a domain, `npm run -w scripts sep24` performs exactly what a wallet does: it fetches stellar.toml, signs the SEP-10 challenge, opens the interactive flow, pays with the memo, and polls `/transaction` until the trade completes.

## Tests

```bash
npm run -ws --if-present test   # shared package and anchor server: no Rust needed
npm test                        # everything, including the Soroban contract tests (needs Rust)
```

- **Contracts (26 tests, `contracts/tests/tests/flows.rs`)**, real token contracts, auth recorded:
  - happy cash-out; release must be signed by the user; double release; happy cash-in; cash-in must be funded by the agent
  - **bond too small**; open trades use up free bond; tier limits; offline agents
  - **timeout refund**; no refund after `mark_sent`; unpaid cash-in expiry
  - **dispute won** (refund + slash), **dispute lost**, cash-in dispute, party checks, evidence window, no dispute on finished trades
  - unbonding can't dodge a slash; slash reaches unbonding funds; operator-only entry points; reputation counters; anchor-funded cash-out refund/dispute/release
- **Shared package (8 tests):** amount math, method flags, contract error decoding, no quotes without a live rate, SEP-7 signing (signed, tampered, wrong key, not SEP-7).
- **Anchor server (18 tests, `anchor-server/test/server.test.ts`):** stellar.toml; SEP-10 challenge validity, a signed login, and rejected unsigned or wrongly signed challenges; SEP-24 auth, the interactive withdraw flow, view-token checks, refusing an agent whose bond is too small, per-user isolation; matching filters and sorts; SEP-38 info, price and validation; cash points (only the agent can publish its own); point of sale (USDC pricing, sign-in and trustline checks, sales and purchases lists).

Every flow was also run on the live site in Chromium, with a real agent in its own browser (see [Live trades you can check](#live-trades-you-can-check)).

## Repository layout

```
contracts/          Soroban workspace: registry, escrow, disputes, tests (soroban-sdk 30.1)
anchor-server/      Express: SEP-1/10/24/38, /api, indexer, keeper, live FX; serves the app too
app/                Next.js 16 app: landing page, wallet app (11 designed screens), SEP-24 hosted page
packages/shared/    Typed contract clients, signing helpers, amounts, FX quotes (used by all three)
scripts/            deploy, sep24-wallet, print-env
deployments/        testnet.json (ids, accounts, txs), deployed wasm
```

## Hosting

### Vercel (one project: app, API and SEP endpoints)

The Express anchor also runs inside the Next.js app, behind a catch-all route (`app/src/app/anchor/[...path]`). `next.config.mjs` rewrites `/api`, `/auth`, `/sep24`, `/sep38`, `/.well-known` and `/health` to it, so one deployment is the whole anchor.

- **State** lives in one private Vercel Blob document (`openanchor/<escrow contract>/store.json`), written with conditional writes and merged per record, so concurrent function instances don't lose each other's changes. Evidence files sit in their own blobs.
- **Background work** (indexing, SEP-24 payment watching, refunds after a deadline, FX refresh) runs right after each response. Wallets and the app poll while a trade is in flight, so it reacts within a few seconds while someone is watching. A daily cron (`app/vercel.json` → `/api/cron`) is the backstop.

Setup:

1. Import the repo in Vercel with **Root Directory `app`**. The framework is Next.js; the install command comes from `app/vercel.json`.
2. Create a **Blob store** (Storage → Blob, private) and connect it to the project. This sets `BLOB_STORE_ID`, and the functions sign in to the store with Vercel's OIDC token. A `BLOB_READ_WRITE_TOKEN` works too.
3. Add the secrets as environment variables: `npm run -w scripts print-env -- https://your-project.vercel.app`. `PUBLIC_URL` is optional on Vercel, because the production domain is picked up automatically.
4. Deploy, register an agent in Agent mode, then run `npm run -w scripts sep24 -- https://your-project.vercel.app` (add `--deposit` for a cash-in).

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
- `ARBITER_TOKEN`

Put them in your host's secret settings.

Useful knobs:

- `FX_FEED_URL`: another USD rates feed with the same JSON shape
- `DELISTED_AGENTS`: comma-separated agent addresses never offered to users (operator moderation, e.g. an agent nobody runs any more)
- `HOME_DOMAIN`
- `CRON_SECRET`: Vercel sends it to the cron route

## Limits and roadmap

**This is unaudited code on testnet.** Mainnet needs an audit, verified fiat legs and community arbiters first.

- **Verifiable fiat legs:** zkTLS or mobile-money API attestations in `mark_sent`, so most disputes resolve automatically.
- **Community arbiters:** a staked arbiter set chosen per dispute, with appeals, replacing the single testnet key.
- **Passkey smart wallets:** secp256r1 signer contracts, so the passkey itself authorizes `release`.
- **SEP-12 KYC** to set the Verified tier automatically, instead of the operator.
- **SEP-31** cross-border payouts through the same agent network.
- Per-corridor FX from local market data, on top of the mid-market feed.
- **Leaner storage before mainnet:** an admin-gated `upgrade` entry point in each contract (they can't be upgraded today, so a change means new contract addresses), a compact trade record, and lifetimes matched to the trade and dispute windows.
- **Itemized point-of-sale receipts:** line items with quantities and unit prices.
