"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { explorerContract } from "@openanchor/shared";
import { Logo } from "@/components/ui";
import { api } from "@/lib/api";
import "./landing.css";

const REPO = process.env.NEXT_PUBLIC_REPO_URL ?? "https://github.com/ezekiel6262/openanchor";

const STEPS = [
  { title: "Pick an amount", body: "Open any Stellar wallet, tap withdraw, and enter how much USDC you want to turn into local money." },
  { title: "Choose an agent", body: "See bonded agents ranked by rate, speed and rating. Only agents whose bond covers your trade appear." },
  { title: "USDC goes to escrow", body: "Your USDC locks in a Soroban contract. The agent sends your money by bank, mobile money or cash." },
  { title: "Release with your code", body: "Once it arrives, show your passkey-signed QR code. The scan releases the USDC to the agent." },
];
const GUARDS = [
  { title: "Bonds bigger than trades", body: "Agents lock USDC on-chain and can only take trades their free bond covers." },
  { title: "Escrow with timeouts", body: "If an agent never pays, your USDC returns to you automatically after the deadline." },
  { title: "QR handshake", body: "Funds release only when you sign, at the moment you have the money." },
  { title: "Disputes that slash", body: "Lose a dispute and the bond pays the user back. Reputation never resets." },
];

type Stats = Awaited<ReturnType<typeof api.stats>>;
type Config = Awaited<ReturnType<typeof api.config>>;

export default function Landing() {
  const [stats, setStats] = useState<Stats>();
  const [cfg, setCfg] = useState<Config>();
  const [origin, setOrigin] = useState("https://your-domain");
  useEffect(() => {
    setOrigin(window.location.origin);
    api.stats().then(setStats).catch(() => {});
    api.config().then(setCfg).catch(() => {});
  }, []);
  const n = (x?: number) => (x === undefined ? "—" : x.toLocaleString("en-US", { maximumFractionDigits: 0 }));

  return (
    <div className="lp">
      <header>
        <div className="wrap">
          <div className="brand"><Logo size={36} /> OpenAnchor</div>
          <nav>
            <a href="#how">How it works</a>
            <a href="#agents">Become an agent</a>
            <a href="#protection">Protection</a>
            <a href="#developers">Developers</a>
          </nav>
          <Link className="cta" href="/app">Launch app</Link>
        </div>
      </header>

      <section className="wrap hero">
        <div className="col">
          <span className="badge"><i /> Built on Stellar · live on testnet</span>
          <h1>Anyone can be an anchor.</h1>
          <p className="lead">OpenAnchor turns everyday people into bonded cash-in and cash-out agents for Stellar. Every trade sits in escrow, and every agent&apos;s locked bond guarantees your refund.</p>
          <div className="row">
            <Link className="cta big" href="/app">Cash out now</Link>
            <Link className="cta big yellow" href="/app/agent">Become an agent</Link>
          </div>
          <div style={{ fontSize: 14, color: "#5e5e5e" }}>Every wallet. Every country. Every person a ramp.</div>
        </div>
        <div className="mock">
          <div className="w">
            <div className="row" style={{ justifyContent: "space-between" }}>
              <div className="row" style={{ gap: 10 }}>
                <div className="avatar">AG</div>
                <div style={{ display: "flex", flexDirection: "column" }}><b style={{ fontSize: 15 }}>Your agent</b><span style={{ fontSize: 12, color: "#6b6b6b" }}>Bond covers this trade</span></div>
              </div>
              <span className="badge" style={{ fontSize: 12, fontWeight: 700 }}>Best rate</span>
            </div>
            <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-end" }}>
              <div style={{ display: "flex", flexDirection: "column", gap: 2 }}><span style={{ fontSize: 12, color: "#6b6b6b" }}>You send</span><span className="big-num" style={{ fontSize: 30 }}>200 USDC</span></div>
              <span style={{ fontSize: 13, fontWeight: 600, color: "#5e5e5e" }}>Bank transfer</span>
            </div>
          </div>
          <div className="d">
            <div className="row" style={{ justifyContent: "space-between", fontSize: 13 }}><b style={{ color: "var(--accent)" }}>Locked in escrow</b><span style={{ color: "#cfcfcf" }}>Agent pays within 14:52</span></div>
            <div className="bar"><div /></div>
          </div>
          <div className="row" style={{ gap: 10 }}><span className="chip">QR release with passkey</span><span className="chip">Refund from bond</span></div>
        </div>
      </section>

      <section className="strip">
        <div className="wrap">
          <span>Speaks the official Stellar anchor standards, so every wallet works with it on day one</span>
          <div className="row" style={{ gap: 10 }}>
            <a className="sep" href="/.well-known/stellar.toml">SEP-1 toml</a>
            <span className="sep">SEP-10 auth</span>
            <a className="sep" href="/sep24/info">SEP-24 ramps</a>
            <a className="sep" href="/sep38/info">SEP-38 quotes</a>
          </div>
        </div>
      </section>

      <section id="how" className="wrap pad col" style={{ gap: 40 }}>
        <div className="col" style={{ gap: 12, maxWidth: 640 }}>
          <span className="eyebrow">How it works</span>
          <h2>Four steps from USDC to cash in hand</h2>
        </div>
        <div className="grid">
          {STEPS.map((s, i) => (
            <div className="hstep" key={s.title}><div className="n">{i + 1}</div><b>{s.title}</b><p>{s.body}</p></div>
          ))}
        </div>
      </section>

      <section id="agents" className="wrap split">
        <div style={{ background: "#f7f7f5" }}>
          <span className="eyebrow">For users</span>
          <h2>Cash in and out from the wallet you already use</h2>
          <ul style={{ color: "#444" }}>
            <li>Compare agents by rate, speed, rating and bond size</li>
            <li>Bank transfer, mobile money or cash meetups</li>
            <li>Refunded automatically if an agent never pays</li>
          </ul>
        </div>
        <div style={{ background: "var(--ink)", color: "#fff" }}>
          <span className="eyebrow" style={{ color: "var(--accent)" }}>For agents</span>
          <h2>Lock a bond, set your rates, start earning</h2>
          <ul style={{ color: "#dadada" }}>
            <li>Your bond sets how much you can trade at once</li>
            <li>Earn a spread on every cash-in and cash-out</li>
            <li>Build an on-chain reputation that follows you</li>
          </ul>
          <Link className="cta yellow" href="/app/agent" style={{ alignSelf: "flex-start" }}>Open agent mode</Link>
        </div>
      </section>

      <section id="protection" className="yellowband">
        <div className="wrap pad col" style={{ gap: 40 }}>
          <h2 style={{ maxWidth: 720 }}>Trust comes from the contract, not the counterparty</h2>
          <div className="grid">
            {GUARDS.map((g) => <div className="guard" key={g.title}><b>{g.title}</b><p>{g.body}</p></div>)}
          </div>
          <div className="stats">
            <div><span>Bonded agents</span><b>{n(stats?.agents)}</b></div>
            <div><span>USDC locked as bond</span><b>{n(stats?.totalBond)}</b></div>
            <div><span>Trades settled</span><b>{n(stats ? stats.completed + stats.refunded : undefined)}</b></div>
            <div><span>Disputes ruled</span><b>{n(stats?.disputes)}</b></div>
          </div>
        </div>
      </section>

      <section id="developers" className="wrap pad" style={{ display: "flex", flexWrap: "wrap", gap: 40, alignItems: "center" }}>
        <div className="col" style={{ flex: "1 1 380px", minWidth: 0, gap: 16 }}>
          <span className="eyebrow">Developers</span>
          <h2>One domain. Every agent behind it.</h2>
          <p style={{ margin: 0, fontSize: 16, lineHeight: 1.6, color: "#4a4a4a" }}>To any Stellar wallet, OpenAnchor looks like a single anchor. Add the home domain and your users can reach every bonded agent, with no new integration.</p>
          {cfg && (
            <div className="contracts">
              {(["registry", "escrow", "disputes"] as const).map((k) => (
                <div key={k}><b style={{ textTransform: "capitalize" }}>{k}</b> · <a href={explorerContract(cfg.deployment.contracts[k])} target="_blank" rel="noreferrer">{cfg.deployment.contracts[k].slice(0, 8)}…{cfg.deployment.contracts[k].slice(-6)}</a></div>
              ))}
            </div>
          )}
        </div>
        <pre>
          <span className="c"># {origin}/.well-known/stellar.toml</span>{"\n"}
          NETWORK_PASSPHRASE = &quot;Test SDF Network ; September 2015&quot;{"\n"}
          WEB_AUTH_ENDPOINT = &quot;{origin}/auth&quot;{"\n"}
          TRANSFER_SERVER_SEP0024 = &quot;{origin}/sep24&quot;{"\n"}
          ANCHOR_QUOTE_SERVER = &quot;{origin}/sep38&quot;{"\n\n"}
          [[CURRENCIES]]{"\n"}
          code = &quot;USDC&quot;{"\n"}
          {cfg && <>issuer = &quot;{cfg.deployment.asset.issuer.slice(0, 12)}…&quot;{"\n"}</>}
          <span className="y">desc = &quot;Cash in and out via bonded agents&quot;</span>
        </pre>
      </section>

      <section className="wrap" style={{ paddingBottom: 88 }}>
        <div className="final">
          <h2 style={{ maxWidth: 620, fontSize: 40 }}>Every wallet. Every country. Every person a ramp.</h2>
          <div className="row">
            <Link className="cta big yellow" href="/app">Try the testnet app</Link>
            {REPO && <a className="cta big ghost" href={REPO}>View the code</a>}
          </div>
        </div>
      </section>

      <footer>
        <div className="wrap">
          <div>OpenAnchor · built for Stellar Hacks: Full Orbit. Live on Stellar testnet with Circle USDC.</div>
          <div className="row" style={{ gap: 20 }}><a href="#how">How it works</a><a href="#protection">Protection</a><a href="/app/arbiter">Arbiter</a></div>
        </div>
      </footer>
    </div>
  );
}
