//! OpenAnchor disputes.
//!
//! Either side of a trade can freeze it by opening a dispute. Both sides post
//! hashes of their evidence (screenshots, transfer references) during the
//! evidence window; the files themselves stay off-chain. An arbiter rules.
//! If the agent loses, the escrowed USDC goes to the user *and* the trade
//! amount is slashed from the agent's bond and paid to the user, so cheating
//! always costs the agent more than it could gain.
//!
//! On testnet the arbiter is a single key; the roadmap replaces it with a
//! rotating panel of bonded community arbiters.
#![no_std]

use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype,
    panic_with_error, Address, BytesN, Env, Vec,
};

const DAY_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 15 * DAY_LEDGERS;
const TTL_EXTEND: u32 = 30 * DAY_LEDGERS;
const MAX_EVIDENCE: u32 = 10;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NotFound = 301,
    AlreadyOpen = 302,
    NotAParty = 303,
    AlreadyRuled = 304,
    EvidenceClosed = 305,
    TooMuchEvidence = 306,
}

// ----- mirrors of escrow types (same XDR encoding) -----

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Kind {
    CashOut = 0,
    CashIn = 1,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Status {
    Open = 0,
    Accepted = 1,
    Paid = 2,
    Released = 3,
    Refunded = 4,
    Disputed = 5,
    Resolved = 6,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Trade {
    pub id: u64,
    pub kind: Kind,
    pub status: Status,
    pub user: Address,
    pub agent: Address,
    pub funder: Address,
    pub amount: i128,
    pub method: u32,
    pub rate_bps: u32,
    pub quote_hash: BytesN<32>,
    pub receipt_hash: Option<BytesN<32>>,
    pub opened_at: u64,
    pub deadline: u64,
    pub closed_at: u64,
}

#[contractclient(name = "EscrowClient")]
pub trait EscrowApi {
    fn get_trade(env: Env, id: u64) -> Trade;
    fn freeze(env: Env, id: u64);
    fn resolve(env: Env, id: u64, user_wins: bool) -> Address;
}

#[contractclient(name = "RegistryClient")]
pub trait RegistryApi {
    fn slash(env: Env, agent: Address, amount: i128, to: Address) -> i128;
}

// ----- disputes -----

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Ruling {
    Pending = 0,
    UserWins = 1,
    AgentWins = 2,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Evidence {
    pub party: Address,
    pub hash: BytesN<32>,
    pub at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Dispute {
    pub trade_id: u64,
    pub opener: Address,
    pub user: Address,
    pub agent: Address,
    pub funder: Address,
    pub amount: i128,
    /// Reason code chosen in the app (0 = didn't receive, 1 = received
    /// less, 2 = stopped replying, 3 = other).
    pub reason: u32,
    pub evidence: Vec<Evidence>,
    pub opened_at: u64,
    pub evidence_until: u64,
    pub ruling: Ruling,
    pub slashed: i128,
    pub ruled_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub admin: Address,
    pub arbiter: Address,
    pub escrow: Address,
    pub registry: Address,
    pub evidence_secs: u64,
}

#[contracttype]
enum Key {
    Config,
    Dispute(u64),
}

// ----- events -----

#[contractevent]
pub struct DisputeOpened {
    #[topic]
    pub trade_id: u64,
    pub opener: Address,
    pub reason: u32,
}

#[contractevent]
pub struct EvidenceSubmitted {
    #[topic]
    pub trade_id: u64,
    #[topic]
    pub party: Address,
    pub hash: BytesN<32>,
}

#[contractevent]
pub struct DisputeRuled {
    #[topic]
    pub trade_id: u64,
    pub user_wins: bool,
    pub slashed: i128,
}

#[contract]
pub struct Disputes;

#[contractimpl]
impl Disputes {
    pub fn __constructor(
        env: Env,
        admin: Address,
        arbiter: Address,
        escrow: Address,
        registry: Address,
        evidence_secs: u64,
    ) {
        env.storage().instance().set(
            &Key::Config,
            &Config {
                admin,
                arbiter,
                escrow,
                registry,
                evidence_secs,
            },
        );
    }

    pub fn set_arbiter(env: Env, arbiter: Address) {
        let mut cfg = Self::config(env.clone());
        cfg.admin.require_auth();
        cfg.arbiter = arbiter;
        env.storage().instance().set(&Key::Config, &cfg);
    }

    /// The user or the agent freezes the trade. Its dispute id is the trade id.
    pub fn open_dispute(
        env: Env,
        trade_id: u64,
        opener: Address,
        reason: u32,
        evidence_hash: Option<BytesN<32>>,
    ) {
        opener.require_auth();
        if env.storage().persistent().has(&Key::Dispute(trade_id)) {
            panic_with_error!(&env, Error::AlreadyOpen);
        }
        let cfg = Self::config(env.clone());
        let escrow = EscrowClient::new(&env, &cfg.escrow);
        let t = escrow.get_trade(&trade_id);
        // The funder counts as a party: on SEP-24 cash outs it is the anchor
        // account acting for a wallet user who can't sign Soroban calls.
        if opener != t.user && opener != t.agent && opener != t.funder {
            panic_with_error!(&env, Error::NotAParty);
        }
        escrow.freeze(&trade_id);

        let now = env.ledger().timestamp();
        let mut evidence = Vec::new(&env);
        if let Some(h) = evidence_hash {
            evidence.push_back(Evidence {
                party: opener.clone(),
                hash: h,
                at: now,
            });
        }
        let d = Dispute {
            trade_id,
            opener: opener.clone(),
            user: t.user,
            agent: t.agent,
            funder: t.funder,
            amount: t.amount,
            reason,
            evidence,
            opened_at: now,
            evidence_until: now + cfg.evidence_secs,
            ruling: Ruling::Pending,
            slashed: 0,
            ruled_at: 0,
        };
        Self::save(&env, &d);
        DisputeOpened {
            trade_id,
            opener,
            reason,
        }
        .publish(&env);
    }

    /// Either party adds the hash of a file or reference. Files stay
    /// off-chain; the hash proves later what was submitted and when.
    pub fn submit_evidence(env: Env, trade_id: u64, party: Address, hash: BytesN<32>) {
        party.require_auth();
        let mut d = Self::load(&env, trade_id);
        if party != d.user && party != d.agent && party != d.funder {
            panic_with_error!(&env, Error::NotAParty);
        }
        if d.ruling != Ruling::Pending {
            panic_with_error!(&env, Error::AlreadyRuled);
        }
        let now = env.ledger().timestamp();
        if now > d.evidence_until {
            panic_with_error!(&env, Error::EvidenceClosed);
        }
        if d.evidence.len() >= MAX_EVIDENCE {
            panic_with_error!(&env, Error::TooMuchEvidence);
        }
        d.evidence.push_back(Evidence {
            party: party.clone(),
            hash: hash.clone(),
            at: now,
        });
        Self::save(&env, &d);
        EvidenceSubmitted {
            trade_id,
            party,
            hash,
        }
        .publish(&env);
    }

    /// Arbiter rules. The arbiter may rule before the evidence window ends
    /// (e.g. when the agent concedes); evidence is closed once ruled.
    /// Returns the amount slashed from the agent's bond.
    pub fn rule(env: Env, trade_id: u64, user_wins: bool) -> i128 {
        let cfg = Self::config(env.clone());
        cfg.arbiter.require_auth();
        let mut d = Self::load(&env, trade_id);
        if d.ruling != Ruling::Pending {
            panic_with_error!(&env, Error::AlreadyRuled);
        }
        let slashed = Self::slash_and_refund(&env, &cfg, &d, user_wins);
        d.ruling = if user_wins {
            Ruling::UserWins
        } else {
            Ruling::AgentWins
        };
        d.slashed = slashed;
        d.ruled_at = env.ledger().timestamp();
        Self::save(&env, &d);
        DisputeRuled {
            trade_id,
            user_wins,
            slashed,
        }
        .publish(&env);
        slashed
    }

    pub fn config(env: Env) -> Config {
        env.storage().instance().get(&Key::Config).unwrap()
    }

    pub fn get_dispute(env: Env, trade_id: u64) -> Dispute {
        Self::load(&env, trade_id)
    }

    pub fn has_dispute(env: Env, trade_id: u64) -> bool {
        env.storage().persistent().has(&Key::Dispute(trade_id))
    }

    // ----- internals -----

    /// Pay out the escrow per the ruling; if the agent lost, also move the
    /// trade amount from their bond to the user.
    fn slash_and_refund(env: &Env, cfg: &Config, d: &Dispute, user_wins: bool) -> i128 {
        EscrowClient::new(env, &cfg.escrow).resolve(&d.trade_id, &user_wins);
        if user_wins {
            RegistryClient::new(env, &cfg.registry).slash(&d.agent, &d.amount, &d.user)
        } else {
            0
        }
    }

    fn load(env: &Env, id: u64) -> Dispute {
        match env.storage().persistent().get(&Key::Dispute(id)) {
            Some(d) => d,
            None => panic_with_error!(env, Error::NotFound),
        }
    }

    fn save(env: &Env, d: &Dispute) {
        let key = Key::Dispute(d.trade_id);
        env.storage().persistent().set(&key, d);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
    }
}
