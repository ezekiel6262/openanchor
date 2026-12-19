//! OpenAnchor trade escrow.
//!
//! Every trade has exactly two endings: the USDC is released to the side that
//! sent local money (which needs the signature of the side that received it),
//! or it goes back. Opening a trade reserves part of the agent's bond in the
//! registry, so an agent can never have more open than their bond covers.
//!
//! Cash out (user sells USDC for local money):
//!   funder = user (or an anchor account acting for a SEP-24 wallet),
//!   agent pays local money, funder signs `release` -> USDC goes to the agent.
//!   Timeout -> USDC refunded to the user.
//! Cash in (user buys USDC with local money):
//!   funder = agent, user pays local money, agent signs `release` -> USDC goes
//!   to the user. Timeout -> USDC back to the agent.
#![no_std]

use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype,
    panic_with_error, symbol_short, token, Address, BytesN, Env, Symbol,
};

const DAY_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 15 * DAY_LEDGERS;
const TTL_EXTEND: u32 = 30 * DAY_LEDGERS;

/// Shortest and longest payment windows an opener may choose.
pub const MIN_WINDOW_SECS: u64 = 60;
pub const MAX_WINDOW_SECS: u64 = 7 * 24 * 3600;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NotFound = 201,
    InvalidAmount = 202,
    InvalidWindow = 203,
    WrongStatus = 204,
    DeadlineNotReached = 205,
    NotAuthorizedCaller = 206,
    SelfTrade = 207,
    NotConfigured = 208,
}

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
    /// Cash out: USDC locked, waiting for the agent to accept.
    Open = 0,
    /// Agent accepted (cash in starts here: the agent funded it).
    Accepted = 1,
    /// The local-money payer says it's sent and posted a receipt hash.
    Paid = 2,
    /// Funder signed: USDC went to the other side.
    Released = 3,
    /// Deadline passed without payment: USDC went back.
    Refunded = 4,
    /// Frozen until the disputes contract rules.
    Disputed = 5,
    /// Ruling paid out.
    Resolved = 6,
}

/// Mirror of the registry's outcome enum (same XDR encoding).
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Outcome {
    Completed = 0,
    Refunded = 1,
    DisputeWon = 2,
    DisputeLost = 3,
    Expired = 4,
}

#[contractclient(name = "RegistryClient")]
pub trait RegistryApi {
    fn lock(env: Env, agent: Address, amount: i128);
    fn unlock(env: Env, agent: Address, amount: i128, outcome: Outcome);
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Trade {
    pub id: u64,
    pub kind: Kind,
    pub status: Status,
    /// The end user. Gets refunds on cash out, gets USDC on cash in.
    pub user: Address,
    pub agent: Address,
    /// Who deposited the USDC and must sign the release.
    pub funder: Address,
    pub amount: i128,
    /// Payout method flag (registry METHOD_* values).
    pub method: u32,
    /// Agent's rate at open, in basis points.
    pub rate_bps: u32,
    /// Hash of the off-chain quote (SEP-38 id, local amount, currency).
    pub quote_hash: BytesN<32>,
    /// Hash of the payer's transfer reference, set by `mark_sent`.
    pub receipt_hash: Option<BytesN<32>>,
    pub opened_at: u64,
    pub deadline: u64,
    pub closed_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub admin: Address,
    pub token: Address,
    pub registry: Address,
    pub disputes: Option<Address>,
}

#[contracttype]
enum Key {
    Config,
    NextId,
    Trade(u64),
}

// ----- events -----

#[contractevent]
pub struct TradeOpened {
    #[topic]
    pub id: u64,
    #[topic]
    pub agent: Address,
    pub user: Address,
    pub amount: i128,
    pub kind: u32,
}

#[contractevent]
pub struct TradeAccepted {
    #[topic]
    pub id: u64,
}

#[contractevent]
pub struct PaymentMarkedSent {
    #[topic]
    pub id: u64,
    pub receipt_hash: BytesN<32>,
}

#[contractevent]
pub struct TradeReleased {
    #[topic]
    pub id: u64,
    #[topic]
    pub to: Address,
    pub amount: i128,
}

#[contractevent]
pub struct TradeRefunded {
    #[topic]
    pub id: u64,
    #[topic]
    pub to: Address,
    pub amount: i128,
}

#[contractevent]
pub struct TradeFrozen {
    #[topic]
    pub id: u64,
}

#[contractevent]
pub struct TradeResolved {
    #[topic]
    pub id: u64,
    #[topic]
    pub to: Address,
    pub user_wins: bool,
}

#[contract]
pub struct Escrow;

#[contractimpl]
impl Escrow {
    pub fn __constructor(env: Env, admin: Address, token: Address, registry: Address) {
        env.storage().instance().set(
            &Key::Config,
            &Config {
                admin,
                token,
                registry,
                disputes: None,
            },
        );
        env.storage().instance().set(&Key::NextId, &1u64);
    }

    pub fn set_disputes(env: Env, disputes: Address) {
        let mut cfg = Self::config(env.clone());
        cfg.admin.require_auth();
        cfg.disputes = Some(disputes);
        env.storage().instance().set(&Key::Config, &cfg);
    }

    /// Open a trade and lock its USDC.
    ///
    /// Cash out: `funder` is the user, or an anchor account forwarding a
    /// SEP-24 wallet's payment for `user`. Cash in: `funder` must be `agent`.
    /// Fails unless the agent's free bond covers `amount`.
    pub fn open_trade(
        env: Env,
        kind: Kind,
        funder: Address,
        user: Address,
        agent: Address,
        amount: i128,
        method: u32,
        rate_bps: u32,
        quote_hash: BytesN<32>,
        window_secs: u64,
    ) -> u64 {
        funder.require_auth();
        if amount <= 0 {
            panic_with_error!(&env, Error::InvalidAmount);
        }
        if !(MIN_WINDOW_SECS..=MAX_WINDOW_SECS).contains(&window_secs) {
            panic_with_error!(&env, Error::InvalidWindow);
        }
        if user == agent {
            panic_with_error!(&env, Error::SelfTrade);
        }
        if kind == Kind::CashIn && funder != agent {
            panic_with_error!(&env, Error::NotAuthorizedCaller);
        }
        if kind == Kind::CashOut && funder == agent {
            panic_with_error!(&env, Error::SelfTrade);
        }
        let cfg = Self::config(env.clone());

        // Bond check first: panics if the agent's free bond is too small.
        RegistryClient::new(&env, &cfg.registry).lock(&agent, &amount);
        token::Client::new(&env, &cfg.token).transfer(
            &funder,
            &env.current_contract_address(),
            &amount,
        );

        let id: u64 = env.storage().instance().get(&Key::NextId).unwrap();
        env.storage().instance().set(&Key::NextId, &(id + 1));
        let now = env.ledger().timestamp();
        let t = Trade {
            id,
            kind,
            status: match kind {
                Kind::CashOut => Status::Open,
                Kind::CashIn => Status::Accepted,
            },
            user,
            agent,
            funder,
            amount,
            method,
            rate_bps,
            quote_hash,
            receipt_hash: None,
            opened_at: now,
            deadline: now + window_secs,
            closed_at: 0,
        };
        Self::save(&env, &t);
        TradeOpened {
            id,
            agent: t.agent.clone(),
            user: t.user.clone(),
            amount,
            kind: kind as u32,
        }
        .publish(&env);
        id
    }

    /// Agent takes a cash-out request.
    pub fn accept(env: Env, id: u64) {
        let mut t = Self::load(&env, id);
        t.agent.require_auth();
        if t.status != Status::Open {
            panic_with_error!(&env, Error::WrongStatus);
        }
        t.status = Status::Accepted;
        Self::save(&env, &t);
        TradeAccepted { id }.publish(&env);
    }

    /// The local-money payer (agent on cash out, user on cash in) says the
    /// money is sent and commits to a hash of the transfer reference. After
    /// this, the timeout refund is off: the other side must release or
    /// dispute.
    pub fn mark_sent(env: Env, id: u64, receipt_hash: BytesN<32>) {
        let mut t = Self::load(&env, id);
        Self::fiat_payer(&t).require_auth();
        if t.status != Status::Accepted {
            panic_with_error!(&env, Error::WrongStatus);
        }
        t.status = Status::Paid;
        t.receipt_hash = Some(receipt_hash.clone());
        Self::save(&env, &t);
        PaymentMarkedSent { id, receipt_hash }.publish(&env);
    }

    /// The funder confirms the local money arrived. Needs the funder's
    /// signature: in the app this is the signed QR code shown at handover,
    /// and anyone (the agent's app) can submit it.
    pub fn release(env: Env, id: u64) {
        let mut t = Self::load(&env, id);
        t.funder.require_auth();
        match t.status {
            Status::Open | Status::Accepted | Status::Paid => {}
            _ => panic_with_error!(&env, Error::WrongStatus),
        }
        let cfg = Self::config(env.clone());
        let to = Self::release_to(&t);
        t.status = Status::Released;
        t.closed_at = env.ledger().timestamp();
        Self::save(&env, &t);
        token::Client::new(&env, &cfg.token).transfer(
            &env.current_contract_address(),
            &to,
            &t.amount,
        );
        RegistryClient::new(&env, &cfg.registry).unlock(&t.agent, &t.amount, &Outcome::Completed);
        TradeReleased {
            id,
            to,
            amount: t.amount,
        }
        .publish(&env);
    }

    /// After the deadline, if nobody marked the local money as sent, anyone
    /// can return the USDC to whoever it should go back to.
    pub fn refund_after_deadline(env: Env, id: u64) {
        let mut t = Self::load(&env, id);
        match t.status {
            Status::Open | Status::Accepted => {}
            _ => panic_with_error!(&env, Error::WrongStatus),
        }
        if env.ledger().timestamp() < t.deadline {
            panic_with_error!(&env, Error::DeadlineNotReached);
        }
        let cfg = Self::config(env.clone());
        let to = Self::refund_to(&t);
        t.status = Status::Refunded;
        t.closed_at = env.ledger().timestamp();
        Self::save(&env, &t);
        token::Client::new(&env, &cfg.token).transfer(
            &env.current_contract_address(),
            &to,
            &t.amount,
        );
        // Only a cash-out timeout is the agent's fault. A cash-in the user
        // never paid for just expires.
        let outcome = match t.kind {
            Kind::CashOut => Outcome::Refunded,
            Kind::CashIn => Outcome::Expired,
        };
        RegistryClient::new(&env, &cfg.registry).unlock(&t.agent, &t.amount, &outcome);
        TradeRefunded {
            id,
            to,
            amount: t.amount,
        }
        .publish(&env);
    }

    // ----- called by the disputes contract -----

    /// Freeze a trade while a dispute is open.
    pub fn freeze(env: Env, id: u64) {
        let cfg = Self::config(env.clone());
        Self::require_disputes(&env, &cfg);
        let mut t = Self::load(&env, id);
        match t.status {
            Status::Open | Status::Accepted | Status::Paid => {}
            _ => panic_with_error!(&env, Error::WrongStatus),
        }
        t.status = Status::Disputed;
        Self::save(&env, &t);
        TradeFrozen { id }.publish(&env);
    }

    /// Pay out a disputed trade per the ruling. Returns who got the USDC.
    pub fn resolve(env: Env, id: u64, user_wins: bool) -> Address {
        let cfg = Self::config(env.clone());
        Self::require_disputes(&env, &cfg);
        let mut t = Self::load(&env, id);
        if t.status != Status::Disputed {
            panic_with_error!(&env, Error::WrongStatus);
        }
        let to = if user_wins {
            t.user.clone()
        } else {
            t.agent.clone()
        };
        // On cash out a ruling for the user is a refund; for the agent it's
        // the release they earned. On cash in it's the other way round.
        let outcome = if user_wins {
            Outcome::DisputeLost
        } else {
            Outcome::DisputeWon
        };
        let pay_to = match (t.kind, user_wins) {
            (Kind::CashOut, true) => Self::refund_to(&t),
            (Kind::CashOut, false) => Self::release_to(&t),
            (Kind::CashIn, true) => Self::release_to(&t),
            (Kind::CashIn, false) => Self::refund_to(&t),
        };
        t.status = Status::Resolved;
        t.closed_at = env.ledger().timestamp();
        Self::save(&env, &t);
        token::Client::new(&env, &cfg.token).transfer(
            &env.current_contract_address(),
            &pay_to,
            &t.amount,
        );
        RegistryClient::new(&env, &cfg.registry).unlock(&t.agent, &t.amount, &outcome);
        TradeResolved {
            id,
            to: pay_to,
            user_wins,
        }
        .publish(&env);
        to
    }

    // ----- views -----

    pub fn config(env: Env) -> Config {
        env.storage().instance().get(&Key::Config).unwrap()
    }

    pub fn get_trade(env: Env, id: u64) -> Trade {
        Self::load(&env, id)
    }

    pub fn trade_count(env: Env) -> u64 {
        let next: u64 = env.storage().instance().get(&Key::NextId).unwrap();
        next - 1
    }

    pub fn status_name(env: Env, id: u64) -> Symbol {
        let t = Self::load(&env, id);
        match t.status {
            Status::Open => symbol_short!("open"),
            Status::Accepted => symbol_short!("accepted"),
            Status::Paid => symbol_short!("paid"),
            Status::Released => symbol_short!("released"),
            Status::Refunded => symbol_short!("refunded"),
            Status::Disputed => symbol_short!("disputed"),
            Status::Resolved => symbol_short!("resolved"),
        }
    }

    // ----- internals -----

    /// Who sends local money: the agent on cash out, the user on cash in.
    fn fiat_payer(t: &Trade) -> Address {
        match t.kind {
            Kind::CashOut => t.agent.clone(),
            Kind::CashIn => t.user.clone(),
        }
    }

    /// Who gets the USDC when the funder releases it.
    fn release_to(t: &Trade) -> Address {
        match t.kind {
            Kind::CashOut => t.agent.clone(),
            Kind::CashIn => t.user.clone(),
        }
    }

    /// Who gets the USDC back on timeout. On cash out that is the user, even
    /// if an anchor account funded the trade for them.
    fn refund_to(t: &Trade) -> Address {
        match t.kind {
            Kind::CashOut => t.user.clone(),
            Kind::CashIn => t.funder.clone(),
        }
    }

    fn require_disputes(env: &Env, cfg: &Config) {
        match &cfg.disputes {
            Some(d) => d.require_auth(),
            None => panic_with_error!(env, Error::NotConfigured),
        }
    }

    fn load(env: &Env, id: u64) -> Trade {
        match env.storage().persistent().get(&Key::Trade(id)) {
            Some(t) => t,
            None => panic_with_error!(env, Error::NotFound),
        }
    }

    fn save(env: &Env, t: &Trade) {
        let key = Key::Trade(t.id);
        env.storage().persistent().set(&key, t);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
    }
}
