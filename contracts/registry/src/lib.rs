//! OpenAnchor agent registry.
//!
//! Holds every agent's USDC bond and reputation. The bond caps how much an
//! agent can have open in trades at once: the escrow contract must `lock`
//! part of the bond before a trade opens, and the disputes contract can
//! `slash` it to pay back a user.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, token,
    Address, Env, String, Symbol, Vec,
};

/// Ledger TTL management: keep entries alive ~30 days, bump when < ~15 days.
const DAY_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 15 * DAY_LEDGERS;
const TTL_EXTEND: u32 = 30 * DAY_LEDGERS;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    AlreadyRegistered = 101,
    NotRegistered = 102,
    InvalidAmount = 103,
    InsufficientFreeBond = 104,
    OverTierLimit = 105,
    NotAuthorizedCaller = 106,
    UnbondingNotReady = 107,
    NothingToWithdraw = 108,
    AgentOffline = 109,
    LockUnderflow = 110,
    InvalidRate = 111,
}

/// Basic agents get a low per-trade limit. Verified agents (identity checked
/// off-chain through a SEP-12 KYC provider, then set by the admin) get more.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Tier {
    Basic = 0,
    Verified = 1,
}

/// How a trade that held part of the bond ended. Feeds reputation.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Outcome {
    Completed = 0,
    Refunded = 1,
    DisputeWon = 2,
    DisputeLost = 3,
    /// Cash in the user never paid for: no fault either way.
    Expired = 4,
}

/// Payout methods, as bit flags in `Agent::methods`.
pub const METHOD_BANK: u32 = 1;
pub const METHOD_MOBILE_MONEY: u32 = 2;
pub const METHOD_CASH: u32 = 4;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Agent {
    pub name: String,
    /// ISO 3166-1 alpha-2 country code, e.g. "NG".
    pub country: Symbol,
    /// Bit flags of METHOD_* values.
    pub methods: u32,
    /// Agent's spread in basis points (50 = 0.5%).
    pub rate_bps: u32,
    pub tier: Tier,
    pub online: bool,
    /// Total USDC posted as bond (7 decimals), excluding amounts being unbonded.
    pub bond: i128,
    /// Part of `bond` currently backing open trades.
    pub locked: i128,
    /// Amount requested for withdrawal; no longer backs new trades.
    pub unbonding: i128,
    /// Ledger timestamp after which `unbonding` can be withdrawn.
    pub unbond_at: u64,
    // Reputation. Never reset.
    pub trades_completed: u32,
    pub trades_refunded: u32,
    pub disputes_won: u32,
    pub disputes_lost: u32,
    pub volume: i128,
    pub slashed_total: i128,
    pub registered_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub admin: Address,
    pub token: Address,
    pub escrow: Option<Address>,
    pub disputes: Option<Address>,
    pub unbonding_secs: u64,
    pub basic_limit: i128,
    pub verified_limit: i128,
}

#[contracttype]
enum Key {
    Config,
    Agent(Address),
    Agents,
}

// ----- events -----

#[contractevent]
pub struct AgentRegistered {
    #[topic]
    pub agent: Address,
}

#[contractevent]
pub struct BondDeposited {
    #[topic]
    pub agent: Address,
    pub amount: i128,
}

#[contractevent]
pub struct UnbondRequested {
    #[topic]
    pub agent: Address,
    pub amount: i128,
}

#[contractevent]
pub struct BondWithdrawn {
    #[topic]
    pub agent: Address,
    pub amount: i128,
}

#[contractevent]
pub struct TierSet {
    #[topic]
    pub agent: Address,
    pub tier: u32,
}

#[contractevent]
pub struct Slashed {
    #[topic]
    pub agent: Address,
    #[topic]
    pub to: Address,
    pub amount: i128,
}

#[contract]
pub struct Registry;

#[contractimpl]
impl Registry {
    pub fn __constructor(
        env: Env,
        admin: Address,
        token: Address,
        unbonding_secs: u64,
        basic_limit: i128,
        verified_limit: i128,
    ) {
        if basic_limit <= 0 || verified_limit < basic_limit {
            panic_with_error!(&env, Error::InvalidAmount);
        }
        let cfg = Config {
            admin,
            token,
            escrow: None,
            disputes: None,
            unbonding_secs,
            basic_limit,
            verified_limit,
        };
        env.storage().instance().set(&Key::Config, &cfg);
        env.storage()
            .instance()
            .set(&Key::Agents, &Vec::<Address>::new(&env));
    }

    // ----- admin -----

    /// Wire up the escrow and disputes contracts. Only they can lock, unlock
    /// and slash bonds.
    pub fn set_operators(env: Env, escrow: Address, disputes: Address) {
        let mut cfg = Self::config(env.clone());
        cfg.admin.require_auth();
        cfg.escrow = Some(escrow);
        cfg.disputes = Some(disputes);
        env.storage().instance().set(&Key::Config, &cfg);
    }

    pub fn set_limits(env: Env, basic_limit: i128, verified_limit: i128) {
        let mut cfg = Self::config(env.clone());
        cfg.admin.require_auth();
        if basic_limit <= 0 || verified_limit < basic_limit {
            panic_with_error!(&env, Error::InvalidAmount);
        }
        cfg.basic_limit = basic_limit;
        cfg.verified_limit = verified_limit;
        env.storage().instance().set(&Key::Config, &cfg);
    }

    /// Admin marks an agent Verified after an off-chain SEP-12 KYC check.
    pub fn set_tier(env: Env, agent: Address, tier: Tier) {
        let cfg = Self::config(env.clone());
        cfg.admin.require_auth();
        let mut a = Self::load(&env, &agent);
        a.tier = tier;
        Self::save(&env, &agent, &a);
        TierSet {
            agent,
            tier: tier as u32,
        }
        .publish(&env);
    }

    // ----- agents -----

    pub fn register_agent(
        env: Env,
        agent: Address,
        name: String,
        country: Symbol,
        methods: u32,
        rate_bps: u32,
    ) {
        agent.require_auth();
        if env.storage().persistent().has(&Key::Agent(agent.clone())) {
            panic_with_error!(&env, Error::AlreadyRegistered);
        }
        if rate_bps > 2_000 {
            panic_with_error!(&env, Error::InvalidRate);
        }
        let a = Agent {
            name,
            country,
            methods,
            rate_bps,
            tier: Tier::Basic,
            online: true,
            bond: 0,
            locked: 0,
            unbonding: 0,
            unbond_at: 0,
            trades_completed: 0,
            trades_refunded: 0,
            disputes_won: 0,
            disputes_lost: 0,
            volume: 0,
            slashed_total: 0,
            registered_at: env.ledger().timestamp(),
        };
        Self::save(&env, &agent, &a);
        let mut list: Vec<Address> = env.storage().instance().get(&Key::Agents).unwrap();
        list.push_back(agent.clone());
        env.storage().instance().set(&Key::Agents, &list);
        Self::bump_instance(&env);
        AgentRegistered { agent }.publish(&env);
    }

    /// Agent edits rates, payout methods and online status.
    pub fn update_profile(env: Env, agent: Address, methods: u32, rate_bps: u32, online: bool) {
        agent.require_auth();
        if rate_bps > 2_000 {
            panic_with_error!(&env, Error::InvalidRate);
        }
        let mut a = Self::load(&env, &agent);
        a.methods = methods;
        a.rate_bps = rate_bps;
        a.online = online;
        Self::save(&env, &agent, &a);
    }

    pub fn deposit_bond(env: Env, agent: Address, amount: i128) -> i128 {
        agent.require_auth();
        if amount <= 0 {
            panic_with_error!(&env, Error::InvalidAmount);
        }
        let cfg = Self::config(env.clone());
        let mut a = Self::load(&env, &agent);
        token::Client::new(&env, &cfg.token).transfer(
            &agent,
            &env.current_contract_address(),
            &amount,
        );
        a.bond += amount;
        Self::save(&env, &agent, &a);
        BondDeposited { agent, amount }.publish(&env);
        a.bond
    }

    /// Start withdrawing part of the bond. The amount stops backing new
    /// trades immediately, and can be withdrawn after the unbonding period,
    /// which leaves time for disputes on recent trades.
    pub fn request_unbond(env: Env, agent: Address, amount: i128) {
        agent.require_auth();
        let cfg = Self::config(env.clone());
        let mut a = Self::load(&env, &agent);
        if amount <= 0 {
            panic_with_error!(&env, Error::InvalidAmount);
        }
        if amount > a.bond - a.locked {
            panic_with_error!(&env, Error::InsufficientFreeBond);
        }
        a.bond -= amount;
        a.unbonding += amount;
        a.unbond_at = env.ledger().timestamp() + cfg.unbonding_secs;
        Self::save(&env, &agent, &a);
        UnbondRequested { agent, amount }.publish(&env);
    }

    /// Withdraw everything whose unbonding period has passed.
    pub fn withdraw_bond(env: Env, agent: Address) -> i128 {
        agent.require_auth();
        let cfg = Self::config(env.clone());
        let mut a = Self::load(&env, &agent);
        if a.unbonding <= 0 {
            panic_with_error!(&env, Error::NothingToWithdraw);
        }
        if env.ledger().timestamp() < a.unbond_at {
            panic_with_error!(&env, Error::UnbondingNotReady);
        }
        let amount = a.unbonding;
        a.unbonding = 0;
        Self::save(&env, &agent, &a);
        token::Client::new(&env, &cfg.token).transfer(
            &env.current_contract_address(),
            &agent,
            &amount,
        );
        BondWithdrawn { agent, amount }.publish(&env);
        amount
    }

    // ----- called by escrow / disputes -----

    /// Reserve `amount` of the agent's bond for a new trade. Fails unless the
    /// free bond covers it and it is within the agent's tier limit.
    pub fn lock(env: Env, agent: Address, amount: i128) {
        let cfg = Self::config(env.clone());
        Self::require_operator(&env, &cfg.escrow);
        let mut a = Self::load(&env, &agent);
        if amount <= 0 {
            panic_with_error!(&env, Error::InvalidAmount);
        }
        if !a.online {
            panic_with_error!(&env, Error::AgentOffline);
        }
        if amount > Self::tier_limit(&cfg, a.tier) {
            panic_with_error!(&env, Error::OverTierLimit);
        }
        if amount > a.bond - a.locked {
            panic_with_error!(&env, Error::InsufficientFreeBond);
        }
        a.locked += amount;
        Self::save(&env, &agent, &a);
    }

    /// Release a trade's hold on the bond and record how the trade ended.
    pub fn unlock(env: Env, agent: Address, amount: i128, outcome: Outcome) {
        let cfg = Self::config(env.clone());
        Self::require_operator(&env, &cfg.escrow);
        let mut a = Self::load(&env, &agent);
        if amount <= 0 || amount > a.locked {
            panic_with_error!(&env, Error::LockUnderflow);
        }
        a.locked -= amount;
        match outcome {
            Outcome::Completed => {
                a.trades_completed += 1;
                a.volume += amount;
            }
            Outcome::Refunded => a.trades_refunded += 1,
            Outcome::DisputeWon => {
                a.disputes_won += 1;
                a.trades_completed += 1;
                a.volume += amount;
            }
            Outcome::DisputeLost => a.disputes_lost += 1,
            Outcome::Expired => {}
        }
        Self::save(&env, &agent, &a);
    }

    /// Move `amount` from the agent's bond to `to`. Only the disputes
    /// contract can call this, after a ruling against the agent. If the bond
    /// is smaller than `amount`, all of it is taken (bond can't go negative).
    pub fn slash(env: Env, agent: Address, amount: i128, to: Address) -> i128 {
        let cfg = Self::config(env.clone());
        Self::require_operator(&env, &cfg.disputes);
        let mut a = Self::load(&env, &agent);
        if amount <= 0 {
            panic_with_error!(&env, Error::InvalidAmount);
        }
        // Slash from active bond first, then from funds being unbonded:
        // starting to unbond must not be a way to dodge a dispute.
        let from_bond = core::cmp::min(amount, a.bond);
        let from_unbonding = core::cmp::min(amount - from_bond, a.unbonding);
        let taken = from_bond + from_unbonding;
        a.bond -= from_bond;
        a.unbonding -= from_unbonding;
        if a.locked > a.bond {
            // Bond shrank below what's held for other trades; keep invariants.
            a.locked = a.bond;
        }
        a.slashed_total += taken;
        Self::save(&env, &agent, &a);
        if taken > 0 {
            token::Client::new(&env, &cfg.token).transfer(
                &env.current_contract_address(),
                &to,
                &taken,
            );
        }
        Slashed {
            agent,
            to,
            amount: taken,
        }
        .publish(&env);
        taken
    }

    // ----- views -----

    pub fn config(env: Env) -> Config {
        env.storage().instance().get(&Key::Config).unwrap()
    }

    pub fn get_agent(env: Env, agent: Address) -> Agent {
        Self::load(&env, &agent)
    }

    pub fn is_agent(env: Env, agent: Address) -> bool {
        env.storage().persistent().has(&Key::Agent(agent))
    }

    pub fn list_agents(env: Env) -> Vec<Address> {
        env.storage().instance().get(&Key::Agents).unwrap()
    }

    /// Bond not tied up in open trades.
    pub fn free_capacity(env: Env, agent: Address) -> i128 {
        let a = Self::load(&env, &agent);
        a.bond - a.locked
    }

    /// Largest single trade this agent can take right now.
    pub fn max_trade(env: Env, agent: Address) -> i128 {
        let cfg = Self::config(env.clone());
        let a = Self::load(&env, &agent);
        if !a.online {
            return 0;
        }
        core::cmp::min(a.bond - a.locked, Self::tier_limit(&cfg, a.tier))
    }

    // ----- internals -----

    fn tier_limit(cfg: &Config, tier: Tier) -> i128 {
        match tier {
            Tier::Basic => cfg.basic_limit,
            Tier::Verified => cfg.verified_limit,
        }
    }

    fn require_operator(env: &Env, op: &Option<Address>) {
        match op {
            Some(addr) => addr.require_auth(),
            None => panic_with_error!(env, Error::NotAuthorizedCaller),
        }
    }

    fn load(env: &Env, agent: &Address) -> Agent {
        let key = Key::Agent(agent.clone());
        match env.storage().persistent().get(&key) {
            Some(a) => a,
            None => panic_with_error!(env, Error::NotRegistered),
        }
    }

    fn save(env: &Env, agent: &Address, a: &Agent) {
        let key = Key::Agent(agent.clone());
        env.storage().persistent().set(&key, a);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
        Self::bump_instance(env);
    }

    fn bump_instance(env: &Env) {
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
    }
}
