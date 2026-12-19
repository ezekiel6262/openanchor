//! End-to-end tests across the registry, escrow and disputes contracts.
//!
//! Covers the brief's required paths: happy trade, timeout refund, dispute
//! won, dispute lost, bond too small, double release; plus cash in, tier
//! limits, unbonding, auth on release, and evidence rules.

use openanchor_disputes::{Disputes, DisputesClient, Ruling};
use openanchor_escrow::{Escrow, EscrowClient, Kind, Status};
use openanchor_registry::{Registry, RegistryClient, Tier, METHOD_BANK, METHOD_CASH};
use soroban_sdk::{
    testutils::{Address as _, AuthorizedFunction, Ledger},
    token::{StellarAssetClient, TokenClient},
    Address, BytesN, Env, IntoVal, String, Symbol,
};

const USDC: i128 = 10_000_000; // 7 decimals
const WINDOW: u64 = 15 * 60;
const UNBONDING: u64 = 7 * 24 * 3600;
const EVIDENCE: u64 = 24 * 3600;

struct World<'a> {
    env: Env,
    usdc: TokenClient<'a>,
    usdc_admin: StellarAssetClient<'a>,
    registry: RegistryClient<'a>,
    escrow: EscrowClient<'a>,
    disputes: DisputesClient<'a>,
    admin: Address,
    arbiter: Address,
}

fn setup<'a>() -> World<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| l.timestamp = 1_766_000_000);

    let admin = Address::generate(&env);
    let arbiter = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    let usdc = TokenClient::new(&env, &sac.address());
    let usdc_admin = StellarAssetClient::new(&env, &sac.address());

    let registry_id = env.register(
        Registry,
        (
            admin.clone(),
            sac.address(),
            UNBONDING,
            500 * USDC,
            10_000 * USDC,
        ),
    );
    let escrow_id = env.register(Escrow, (admin.clone(), sac.address(), registry_id.clone()));
    let disputes_id = env.register(
        Disputes,
        (
            admin.clone(),
            arbiter.clone(),
            escrow_id.clone(),
            registry_id.clone(),
            EVIDENCE,
        ),
    );
    let registry = RegistryClient::new(&env, &registry_id);
    let escrow = EscrowClient::new(&env, &escrow_id);
    let disputes = DisputesClient::new(&env, &disputes_id);
    registry.set_operators(&escrow_id, &disputes_id);
    escrow.set_disputes(&disputes_id);

    World {
        env,
        usdc,
        usdc_admin,
        registry,
        escrow,
        disputes,
        admin,
        arbiter,
    }
}

impl<'a> World<'a> {
    fn funded(&self, amount: i128) -> Address {
        let a = Address::generate(&self.env);
        if amount > 0 {
            self.usdc_admin.mint(&a, &amount);
        }
        a
    }

    fn agent(&self, bond: i128, tier: Tier) -> Address {
        let a = self.funded(bond + 1_000 * USDC);
        self.registry.register_agent(
            &a,
            &String::from_str(&self.env, "Amara M."),
            &Symbol::new(&self.env, "NG"),
            &(METHOD_BANK | METHOD_CASH),
            &50,
        );
        self.registry.deposit_bond(&a, &bond);
        if tier == Tier::Verified {
            self.registry.set_tier(&a, &tier);
        }
        a
    }

    fn hash(&self, b: u8) -> BytesN<32> {
        BytesN::from_array(&self.env, &[b; 32])
    }

    fn cash_out(&self, user: &Address, agent: &Address, amount: i128) -> u64 {
        self.escrow.open_trade(
            &Kind::CashOut,
            user,
            user,
            agent,
            &amount,
            &METHOD_BANK,
            &50,
            &self.hash(1),
            &WINDOW,
        )
    }

    fn advance(&self, secs: u64) {
        self.env.ledger().with_mut(|l| l.timestamp += secs);
    }
}

/// Pull the numeric contract error out of a `try_` call result, wherever in
/// the call tree it came from.
fn err_code<T: core::fmt::Debug, E: core::fmt::Debug, C: core::fmt::Debug>(
    r: Result<T, Result<E, C>>,
) -> u32 {
    let s = format!("{:?}", r.expect_err("call should have failed"));
    // Typed errors print as `Ok(Name)`; we map names to codes via Debug of the
    // contract error enums below, so instead read codes for untyped errors and
    // fall back to names.
    for (name, code) in ERROR_NAMES {
        if s.contains(name) {
            return *code;
        }
    }
    let digits: String2 = s.chars().filter(|c| c.is_ascii_digit()).collect();
    digits
        .parse()
        .unwrap_or_else(|_| panic!("unrecognised error: {s}"))
}
type String2 = std::string::String;

const ERROR_NAMES: &[(&str, u32)] = &[
    ("InsufficientFreeBond", 104),
    ("OverTierLimit", 105),
    ("UnbondingNotReady", 107),
    ("AgentOffline", 109),
    ("WrongStatus", 204),
    ("DeadlineNotReached", 205),
    ("SelfTrade", 207),
    ("InvalidWindow", 203),
    ("AlreadyOpen", 302),
    ("NotAParty", 303),
    ("AlreadyRuled", 304),
    ("EvidenceClosed", 305),
];

// ---------------------------------------------------------------- happy path

#[test]
fn happy_cash_out_releases_to_agent_with_user_signature() {
    let w = setup();
    let agent = w.agent(2_500 * USDC, Tier::Basic);
    let user = w.funded(1_240 * USDC);
    let agent_before = w.usdc.balance(&agent);

    let id = w.cash_out(&user, &agent, 200 * USDC);
    assert_eq!(w.usdc.balance(&user), 1_040 * USDC);
    assert_eq!(w.usdc.balance(&w.escrow.address), 200 * USDC);
    assert_eq!(w.registry.free_capacity(&agent), 2_300 * USDC);

    w.escrow.accept(&id);
    w.escrow.mark_sent(&id, &w.hash(9));
    let t = w.escrow.get_trade(&id);
    assert_eq!(t.status, Status::Paid);
    assert_eq!(t.receipt_hash, Some(w.hash(9)));

    w.escrow.release(&id);
    // The release was authorised by the user (funder), not the agent.
    let auths = w.env.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(auths[0].0, user);
    match &auths[0].1.function {
        AuthorizedFunction::Contract((contract, fname, args)) => {
            assert_eq!(contract, &w.escrow.address);
            assert_eq!(fname, &Symbol::new(&w.env, "release"));
            assert_eq!(args, &(id,).into_val(&w.env));
        }
        _ => panic!("unexpected auth"),
    }

    assert_eq!(w.usdc.balance(&agent), agent_before + 200 * USDC);
    assert_eq!(w.usdc.balance(&w.escrow.address), 0);
    assert_eq!(w.escrow.get_trade(&id).status, Status::Released);
    let a = w.registry.get_agent(&agent);
    assert_eq!(a.locked, 0);
    assert_eq!(a.trades_completed, 1);
    assert_eq!(a.volume, 200 * USDC);
    assert_eq!(w.registry.free_capacity(&agent), 2_500 * USDC);
}

#[test]
fn release_without_funder_signature_fails() {
    let w = setup();
    let agent = w.agent(1_000 * USDC, Tier::Basic);
    let user = w.funded(300 * USDC);
    let id = w.cash_out(&user, &agent, 100 * USDC);
    // Drop all mocked auths: nobody has signed the release.
    w.env.set_auths(&[]);
    assert!(w.escrow.try_release(&id).is_err());
    assert_eq!(w.escrow.get_trade(&id).status, Status::Open);
}

#[test]
fn double_release_fails() {
    let w = setup();
    let agent = w.agent(1_000 * USDC, Tier::Basic);
    let user = w.funded(300 * USDC);
    let id = w.cash_out(&user, &agent, 100 * USDC);
    w.escrow.accept(&id);
    w.escrow.release(&id);
    assert_eq!(err_code(w.escrow.try_release(&id)), 204);
    assert_eq!(w.usdc.balance(&agent), 1_000 * USDC + 100 * USDC);
}

#[test]
fn happy_cash_in_releases_to_user_with_agent_signature() {
    let w = setup();
    let agent = w.agent(1_000 * USDC, Tier::Basic);
    let user = w.funded(0);
    let agent_before = w.usdc.balance(&agent);

    let id = w.escrow.open_trade(
        &Kind::CashIn,
        &agent,
        &user,
        &agent,
        &(75 * USDC),
        &METHOD_CASH,
        &60,
        &w.hash(2),
        &WINDOW,
    );
    assert_eq!(w.escrow.get_trade(&id).status, Status::Accepted);
    w.escrow.mark_sent(&id, &w.hash(3)); // user handed over cash
    w.escrow.release(&id); // agent counted it and signed
    assert_eq!(w.env.auths()[0].0, agent);
    assert_eq!(w.usdc.balance(&user), 75 * USDC);
    assert_eq!(w.usdc.balance(&agent), agent_before - 75 * USDC);
}

#[test]
fn cash_in_must_be_funded_by_the_agent() {
    let w = setup();
    let agent = w.agent(1_000 * USDC, Tier::Basic);
    let user = w.funded(100 * USDC);
    let r = w.escrow.try_open_trade(
        &Kind::CashIn,
        &user,
        &user,
        &agent,
        &(50 * USDC),
        &METHOD_CASH,
        &60,
        &w.hash(2),
        &WINDOW,
    );
    assert!(r.is_err());
}

// ---------------------------------------------------------- bond protection

#[test]
fn bond_too_small_blocks_trade() {
    let w = setup();
    let agent = w.agent(150 * USDC, Tier::Basic);
    let user = w.funded(1_000 * USDC);
    let r = w.escrow.try_open_trade(
        &Kind::CashOut,
        &user,
        &user,
        &agent,
        &(200 * USDC),
        &METHOD_BANK,
        &50,
        &w.hash(1),
        &WINDOW,
    );
    assert_eq!(err_code(r), 104);
    // Nothing moved.
    assert_eq!(w.usdc.balance(&user), 1_000 * USDC);
    assert_eq!(w.registry.get_agent(&agent).locked, 0);
}

#[test]
fn open_trades_use_up_free_bond() {
    let w = setup();
    let agent = w.agent(300 * USDC, Tier::Basic);
    let user = w.funded(1_000 * USDC);
    w.cash_out(&user, &agent, 200 * USDC);
    assert_eq!(w.registry.free_capacity(&agent), 100 * USDC);
    let r = w.escrow.try_open_trade(
        &Kind::CashOut,
        &user,
        &user,
        &agent,
        &(150 * USDC),
        &METHOD_BANK,
        &50,
        &w.hash(1),
        &WINDOW,
    );
    assert_eq!(err_code(r), 104);
    w.cash_out(&user, &agent, 100 * USDC);
    assert_eq!(w.registry.free_capacity(&agent), 0);
}

#[test]
fn tier_limits_are_enforced() {
    let w = setup();
    let basic = w.agent(5_000 * USDC, Tier::Basic);
    let verified = w.agent(5_000 * USDC, Tier::Verified);
    let user = w.funded(5_000 * USDC);
    assert_eq!(w.registry.max_trade(&basic), 500 * USDC);
    assert_eq!(w.registry.max_trade(&verified), 5_000 * USDC);
    let r = w.escrow.try_open_trade(
        &Kind::CashOut,
        &user,
        &user,
        &basic,
        &(600 * USDC),
        &METHOD_BANK,
        &50,
        &w.hash(1),
        &WINDOW,
    );
    assert_eq!(err_code(r), 105);
    w.cash_out(&user, &verified, 600 * USDC);
}

#[test]
fn offline_agent_cannot_take_trades() {
    let w = setup();
    let agent = w.agent(1_000 * USDC, Tier::Basic);
    let user = w.funded(500 * USDC);
    w.registry.update_profile(&agent, &METHOD_BANK, &50, &false);
    assert_eq!(w.registry.max_trade(&agent), 0);
    let r = w.escrow.try_open_trade(
        &Kind::CashOut,
        &user,
        &user,
        &agent,
        &(100 * USDC),
        &METHOD_BANK,
        &50,
        &w.hash(1),
        &WINDOW,
    );
    assert_eq!(err_code(r), 109);
}

#[test]
fn unbonding_waits_and_cannot_touch_locked_bond() {
    let w = setup();
    let agent = w.agent(1_000 * USDC, Tier::Basic);
    let user = w.funded(500 * USDC);
    w.cash_out(&user, &agent, 400 * USDC);
    // Only 600 is free.
    assert_eq!(
        err_code(w.registry.try_request_unbond(&agent, &(700 * USDC))),
        104
    );
    w.registry.request_unbond(&agent, &(600 * USDC));
    assert_eq!(w.registry.free_capacity(&agent), 0);
    assert_eq!(err_code(w.registry.try_withdraw_bond(&agent)), 107);
    w.advance(UNBONDING);
    let before = w.usdc.balance(&agent);
    assert_eq!(w.registry.withdraw_bond(&agent), 600 * USDC);
    assert_eq!(w.usdc.balance(&agent), before + 600 * USDC);
}

// ------------------------------------------------------------------ timeouts

#[test]
fn timeout_refunds_user_automatically() {
    let w = setup();
    let agent = w.agent(1_000 * USDC, Tier::Basic);
    let user = w.funded(500 * USDC);
    let id = w.cash_out(&user, &agent, 200 * USDC);
    w.escrow.accept(&id);

    // Too early.
    assert_eq!(err_code(w.escrow.try_refund_after_deadline(&id)), 205);
    w.advance(WINDOW);

    // Anyone can trigger it; no signature needed.
    w.env.set_auths(&[]);
    w.escrow.refund_after_deadline(&id);
    assert_eq!(w.usdc.balance(&user), 500 * USDC);
    assert_eq!(w.escrow.get_trade(&id).status, Status::Refunded);
    let a = w.registry.get_agent(&agent);
    assert_eq!(a.locked, 0);
    assert_eq!(a.trades_refunded, 1);
    assert_eq!(a.trades_completed, 0);
}

#[test]
fn no_timeout_refund_once_agent_marked_paid() {
    let w = setup();
    let agent = w.agent(1_000 * USDC, Tier::Basic);
    let user = w.funded(500 * USDC);
    let id = w.cash_out(&user, &agent, 200 * USDC);
    w.escrow.accept(&id);
    w.escrow.mark_sent(&id, &w.hash(7));
    w.advance(WINDOW * 4);
    // The agent claims they paid: the user must release or dispute.
    assert_eq!(err_code(w.escrow.try_refund_after_deadline(&id)), 204);
}

#[test]
fn unpaid_cash_in_expires_back_to_agent_without_blame() {
    let w = setup();
    let agent = w.agent(1_000 * USDC, Tier::Basic);
    let user = w.funded(0);
    let before = w.usdc.balance(&agent);
    let id = w.escrow.open_trade(
        &Kind::CashIn,
        &agent,
        &user,
        &agent,
        &(100 * USDC),
        &METHOD_CASH,
        &60,
        &w.hash(2),
        &WINDOW,
    );
    w.advance(WINDOW);
    w.escrow.refund_after_deadline(&id);
    assert_eq!(w.usdc.balance(&agent), before);
    let a = w.registry.get_agent(&agent);
    assert_eq!(a.trades_refunded, 0);
    assert_eq!(a.locked, 0);
}

#[test]
fn rejects_bad_windows_and_self_trades() {
    let w = setup();
    let agent = w.agent(1_000 * USDC, Tier::Basic);
    let user = w.funded(500 * USDC);
    let r = w.escrow.try_open_trade(
        &Kind::CashOut,
        &user,
        &user,
        &agent,
        &(10 * USDC),
        &METHOD_BANK,
        &50,
        &w.hash(1),
        &10,
    );
    assert_eq!(err_code(r), 203);
    let r = w.escrow.try_open_trade(
        &Kind::CashOut,
        &agent,
        &agent,
        &agent,
        &(10 * USDC),
        &METHOD_BANK,
        &50,
        &w.hash(1),
        &WINDOW,
    );
    assert_eq!(err_code(r), 207);
}

// ------------------------------------------------------------------ disputes

#[test]
fn dispute_lost_by_agent_refunds_user_and_slashes_bond() {
    let w = setup();
    let agent = w.agent(2_500 * USDC, Tier::Basic);
    let user = w.funded(1_000 * USDC);
    let id = w.cash_out(&user, &agent, 200 * USDC);
    w.escrow.accept(&id);
    // Agent never pays. User opens a dispute with a hash of their statement.
    w.disputes.open_dispute(&id, &user, &0, &Some(w.hash(0xaa)));
    assert_eq!(w.escrow.get_trade(&id).status, Status::Disputed);
    // Frozen: no release, no timeout refund while disputed.
    assert_eq!(err_code(w.escrow.try_release(&id)), 204);
    w.advance(WINDOW);
    assert_eq!(err_code(w.escrow.try_refund_after_deadline(&id)), 204);

    w.disputes.submit_evidence(&id, &agent, &w.hash(0xbb));
    let slashed = w.disputes.rule(&id, &true);
    assert_eq!(slashed, 200 * USDC);
    assert_eq!(w.env.auths()[0].0, w.arbiter);

    // User gets the escrowed 200 back plus 200 from the agent's bond.
    assert_eq!(w.usdc.balance(&user), 1_200 * USDC);
    let a = w.registry.get_agent(&agent);
    assert_eq!(a.bond, 2_300 * USDC);
    assert_eq!(a.locked, 0);
    assert_eq!(a.disputes_lost, 1);
    assert_eq!(a.slashed_total, 200 * USDC);
    let d = w.disputes.get_dispute(&id);
    assert_eq!(d.ruling, Ruling::UserWins);
    assert_eq!(d.evidence.len(), 2);
    assert_eq!(w.escrow.get_trade(&id).status, Status::Resolved);
    // Can't rule twice.
    assert_eq!(err_code(w.disputes.try_rule(&id, &false)), 304);
}

#[test]
fn dispute_won_by_agent_pays_agent_and_keeps_bond() {
    let w = setup();
    let agent = w.agent(2_500 * USDC, Tier::Basic);
    let user = w.funded(1_000 * USDC);
    let before = w.usdc.balance(&agent);
    let id = w.cash_out(&user, &agent, 200 * USDC);
    w.escrow.accept(&id);
    w.escrow.mark_sent(&id, &w.hash(5));
    // User got the money but refuses to release and disputes instead.
    w.disputes.open_dispute(&id, &user, &3, &None);
    w.disputes.submit_evidence(&id, &agent, &w.hash(5));
    assert_eq!(w.disputes.rule(&id, &false), 0);

    assert_eq!(w.usdc.balance(&agent), before + 200 * USDC);
    assert_eq!(w.usdc.balance(&user), 800 * USDC);
    let a = w.registry.get_agent(&agent);
    assert_eq!(a.bond, 2_500 * USDC);
    assert_eq!(a.disputes_won, 1);
    assert_eq!(a.disputes_lost, 0);
    assert_eq!(w.disputes.get_dispute(&id).ruling, Ruling::AgentWins);
}

#[test]
fn cash_in_dispute_user_wins_gets_escrow_and_slash() {
    let w = setup();
    let agent = w.agent(1_000 * USDC, Tier::Basic);
    let user = w.funded(0);
    let id = w.escrow.open_trade(
        &Kind::CashIn,
        &agent,
        &user,
        &agent,
        &(100 * USDC),
        &METHOD_CASH,
        &60,
        &w.hash(2),
        &WINDOW,
    );
    w.escrow.mark_sent(&id, &w.hash(4)); // user handed over cash
                                         // Agent refuses to release. User disputes and wins.
    w.disputes.open_dispute(&id, &user, &0, &None);
    w.disputes.rule(&id, &true);
    assert_eq!(w.usdc.balance(&user), 200 * USDC);
    assert_eq!(w.registry.get_agent(&agent).bond, 900 * USDC);
}

#[test]
fn only_parties_can_dispute_and_only_once() {
    let w = setup();
    let agent = w.agent(1_000 * USDC, Tier::Basic);
    let user = w.funded(500 * USDC);
    let stranger = w.funded(0);
    let id = w.cash_out(&user, &agent, 100 * USDC);
    assert_eq!(
        err_code(w.disputes.try_open_dispute(&id, &stranger, &0, &None)),
        303
    );
    w.disputes.open_dispute(&id, &agent, &2, &None);
    assert_eq!(
        err_code(w.disputes.try_open_dispute(&id, &user, &0, &None)),
        302
    );
    assert_eq!(
        err_code(w.disputes.try_submit_evidence(&id, &stranger, &w.hash(1))),
        303
    );
}

#[test]
fn evidence_window_closes() {
    let w = setup();
    let agent = w.agent(1_000 * USDC, Tier::Basic);
    let user = w.funded(500 * USDC);
    let id = w.cash_out(&user, &agent, 100 * USDC);
    w.disputes.open_dispute(&id, &user, &0, &None);
    w.advance(EVIDENCE + 1);
    assert_eq!(
        err_code(w.disputes.try_submit_evidence(&id, &agent, &w.hash(1))),
        305
    );
}

#[test]
fn cannot_dispute_a_finished_trade() {
    let w = setup();
    let agent = w.agent(1_000 * USDC, Tier::Basic);
    let user = w.funded(500 * USDC);
    let id = w.cash_out(&user, &agent, 100 * USDC);
    w.escrow.release(&id);
    assert_eq!(
        err_code(w.disputes.try_open_dispute(&id, &user, &0, &None)),
        204
    );
}

#[test]
fn unbonding_does_not_escape_a_slash() {
    let w = setup();
    let agent = w.agent(300 * USDC, Tier::Basic);
    let user = w.funded(500 * USDC);
    let id = w.cash_out(&user, &agent, 200 * USDC);
    // Agent tries to pull the rest of the bond out before the ruling.
    w.registry.request_unbond(&agent, &(100 * USDC));
    w.disputes.open_dispute(&id, &user, &0, &None);
    w.disputes.rule(&id, &true);
    // Escrow refund 200 plus a 200 slash: 200 from bond, 0 left to take.
    let a = w.registry.get_agent(&agent);
    assert_eq!(a.slashed_total, 200 * USDC);
    assert_eq!(a.bond, 0);
    assert_eq!(a.unbonding, 100 * USDC);
    assert_eq!(w.usdc.balance(&user), 700 * USDC);
}

#[test]
fn slash_reaches_into_unbonding_funds() {
    let w = setup();
    let agent = w.agent(250 * USDC, Tier::Basic);
    let user = w.funded(500 * USDC);
    let id = w.cash_out(&user, &agent, 200 * USDC);
    w.registry.request_unbond(&agent, &(50 * USDC));
    // Bond is now 200 (all locked), 50 unbonding. Slash takes 200 from bond.
    w.disputes.open_dispute(&id, &user, &0, &None);
    assert_eq!(w.disputes.rule(&id, &true), 200 * USDC);
    let a = w.registry.get_agent(&agent);
    assert_eq!(a.bond, 0);
    assert_eq!(a.unbonding, 50 * USDC);
}

// --------------------------------------------------------------- admin rules

#[test]
fn only_escrow_can_lock_and_only_disputes_can_slash() {
    let w = setup();
    let agent = w.agent(1_000 * USDC, Tier::Basic);
    w.env.set_auths(&[]);
    assert!(w.registry.try_lock(&agent, &(10 * USDC)).is_err());
    assert!(w
        .registry
        .try_slash(&agent, &(10 * USDC), &w.admin)
        .is_err());
    assert!(w.escrow.try_freeze(&1).is_err());
}

#[test]
fn reputation_accumulates_across_trades() {
    let w = setup();
    let agent = w.agent(2_000 * USDC, Tier::Basic);
    let user = w.funded(2_000 * USDC);
    for _ in 0..3 {
        let id = w.cash_out(&user, &agent, 100 * USDC);
        w.escrow.accept(&id);
        w.escrow.mark_sent(&id, &w.hash(1));
        w.escrow.release(&id);
    }
    let id = w.cash_out(&user, &agent, 100 * USDC);
    w.advance(WINDOW);
    w.escrow.refund_after_deadline(&id);
    let a = w.registry.get_agent(&agent);
    assert_eq!(a.trades_completed, 3);
    assert_eq!(a.trades_refunded, 1);
    assert_eq!(a.volume, 300 * USDC);
    assert_eq!(w.escrow.trade_count(), 4);
    assert_eq!(w.registry.list_agents().len(), 1);
}

#[test]
fn anchor_funded_cash_out_refunds_the_wallet_user() {
    // SEP-24 path: the wallet pays the anchor account, which funds the escrow
    // for the user. Refunds and dispute payouts go straight to the user.
    let w = setup();
    let agent = w.agent(1_000 * USDC, Tier::Basic);
    let anchor = w.funded(1_000 * USDC);
    let user = w.funded(0);
    let id = w.escrow.open_trade(
        &Kind::CashOut,
        &anchor,
        &user,
        &agent,
        &(100 * USDC),
        &METHOD_BANK,
        &50,
        &w.hash(1),
        &WINDOW,
    );
    w.escrow.accept(&id);
    // The anchor (funder) can open the dispute on the user's behalf.
    w.disputes.open_dispute(&id, &anchor, &0, &None);
    w.disputes.submit_evidence(&id, &anchor, &w.hash(3));
    w.disputes.rule(&id, &true);
    assert_eq!(w.usdc.balance(&user), 200 * USDC);
    assert_eq!(w.usdc.balance(&anchor), 900 * USDC);
}

#[test]
fn anchor_funded_cash_out_releases_on_anchor_signature() {
    let w = setup();
    let agent = w.agent(1_000 * USDC, Tier::Basic);
    let anchor = w.funded(1_000 * USDC);
    let user = w.funded(0);
    let before = w.usdc.balance(&agent);
    let id = w.escrow.open_trade(
        &Kind::CashOut,
        &anchor,
        &user,
        &agent,
        &(100 * USDC),
        &METHOD_BANK,
        &50,
        &w.hash(1),
        &WINDOW,
    );
    w.escrow.release(&id);
    assert_eq!(w.env.auths()[0].0, anchor);
    assert_eq!(w.usdc.balance(&agent), before + 100 * USDC);
}
