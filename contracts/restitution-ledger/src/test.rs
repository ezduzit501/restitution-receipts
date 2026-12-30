#![cfg(test)]
extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, AuthorizedFunction, Events as _, Ledger, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    Address, BytesN, Env, Event, IntoVal, String, Symbol,
};

const START: u64 = 1_780_000_000;
const DAY: u64 = 86_400;

struct Setup<'a> {
    env: Env,
    client: RestitutionLedgerClient<'a>,
    token: TokenClient<'a>,
    token_admin: StellarAssetClient<'a>,
    contract: Address,
    admin: Address,
    clerk: Address,
    payer: Address,
    family: Address,
    victim: Address,
    court: Address,
}

fn setup<'a>() -> Setup<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(START);

    let sac_admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(sac_admin);
    let token = TokenClient::new(&env, &sac.address());
    let token_admin = StellarAssetClient::new(&env, &sac.address());

    let admin = Address::generate(&env);
    let contract = env.register(RestitutionLedger, (admin.clone(), sac.address()));
    let client = RestitutionLedgerClient::new(&env, &contract);

    let clerk = Address::generate(&env);
    let payer = Address::generate(&env);
    let family = Address::generate(&env);
    let victim = Address::generate(&env);
    let court = Address::generate(&env);
    token_admin.mint(&payer, &100_000);
    token_admin.mint(&family, &100_000);

    client.register_clerk(
        &clerk,
        &name(&env, "Example County Circuit Clerk (fictional)"),
    );

    Setup {
        env,
        client,
        token,
        token_admin,
        contract,
        admin,
        clerk,
        payer,
        family,
        victim,
        court,
    }
}

fn name(env: &Env, s: &str) -> String {
    String::from_str(env, s)
}

fn h(env: &Env, b: u8) -> BytesN<32> {
    BytesN::from_array(env, &[b; 32])
}

/// Opens a case for `total` with a 60% victim share and no due date.
fn open(s: &Setup, ref_byte: u8, total: i128) -> u32 {
    open_with(s, ref_byte, total, 6_000)
}

fn open_with(s: &Setup, ref_byte: u8, total: i128, bps: u32) -> u32 {
    s.client.open_case(
        &s.clerk,
        &h(&s.env, ref_byte),
        &s.payer,
        &s.victim,
        &s.court,
        &total,
        &bps,
        &None,
    )
}

fn pay(s: &Setup, id: u32, from: &Address, amount: i128) -> Receipt {
    s.client.pay(&id, from, &amount, &h(&s.env, 0))
}

// ---------------------------------------------------------------- setup and story

#[test]
fn constructor_sets_admin_and_token() {
    let s = setup();
    assert_eq!(s.client.admin(), s.admin);
    assert_eq!(s.client.token(), s.token.address);
    assert_eq!(s.client.case_count(), 0);
    assert_eq!(s.client.receipt_count(), 0);
    let c = s.client.get_clerk(&s.clerk);
    assert!(c.active);
    assert_eq!(c.registered_at, START);
    assert_eq!(c.cases_opened, 0);
}

#[test]
fn full_story_from_open_to_paid_in_full() {
    let s = setup();
    let due = START + 365 * DAY;
    let id = s.client.open_case(
        &s.clerk,
        &h(&s.env, 1),
        &s.payer,
        &s.victim,
        &s.court,
        &1_000,
        &7_500,
        &Some(due),
    );
    assert_eq!(id, 1);
    let c = s.client.get_case(&id);
    assert_eq!(c.status, CaseStatus::Open);
    assert_eq!(c.due_date, Some(due));
    assert_eq!(c.opened_at, START);
    assert_eq!(s.client.remaining(&id), 1_000);
    assert_eq!(s.client.get_clerk(&s.clerk).cases_opened, 1);
    assert_eq!(s.client.case_id_by_ref(&h(&s.env, 1)), id);

    // Payment 1 by the payer.
    s.env.ledger().set_timestamp(START + 30 * DAY);
    let r1 = s.client.pay(&id, &s.payer, &400, &h(&s.env, 9));
    assert_eq!(r1.id, 1);
    assert_eq!(r1.index, 1);
    assert_eq!(r1.victim_amount, 300);
    assert_eq!(r1.court_amount, 100);
    assert_eq!(r1.remaining_after, 600);
    assert_eq!(r1.paid_at, START + 30 * DAY);
    assert_eq!(r1.memo_hash, h(&s.env, 9));

    // Payment 2 by a family member, on the payer's behalf.
    s.env.ledger().set_timestamp(START + 60 * DAY);
    let r2 = pay(&s, id, &s.family, 350);
    assert_eq!(r2.payer_of_record, s.payer);
    assert_eq!(r2.from, s.family);
    assert_eq!(r2.remaining_after, 250);

    // Final payment.
    s.env.ledger().set_timestamp(START + 90 * DAY);
    let r3 = pay(&s, id, &s.payer, 250);
    assert_eq!(r3.remaining_after, 0);
    assert_eq!(r3.index, 3);

    let last = s.env.events().all().events().last().unwrap().clone();
    let expected = PaidFullEvent {
        case_id: id,
        case_ref: h(&s.env, 1),
        total_owed: 1_000,
        receipt_count: 3,
        paid_in_full_at: START + 90 * DAY,
    };
    assert_eq!(last, expected.to_xdr(&s.env, &s.contract));

    let c = s.client.get_case(&id);
    assert_eq!(c.status, CaseStatus::PaidInFull);
    assert_eq!(c.paid, 1_000);
    assert_eq!(c.victim_paid, 750);
    assert_eq!(c.court_paid, 250);
    assert_eq!(c.paid_in_full_at, START + 90 * DAY);

    // Money went straight through. The contract holds nothing.
    assert_eq!(s.token.balance(&s.victim), 750);
    assert_eq!(s.token.balance(&s.court), 250);
    assert_eq!(s.token.balance(&s.contract), 0);
    assert_eq!(s.token.balance(&s.payer), 100_000 - 650);
    assert_eq!(s.token.balance(&s.family), 100_000 - 350);

    let cert = s.client.certificate(&id);
    assert_eq!(cert.status, CaseStatus::PaidInFull);
    assert_eq!(cert.case_ref, h(&s.env, 1));
    assert_eq!(cert.total_owed, 1_000);
    assert_eq!(cert.paid, 1_000);
    assert_eq!(cert.receipt_count, 3);
    assert_eq!(cert.paid_in_full_at, START + 90 * DAY);
    assert_eq!(cert.clerk, s.clerk);
    assert_eq!(s.client.certificate_by_ref(&h(&s.env, 1)), cert);

    // Closed: no more payments.
    assert_eq!(
        s.client.try_pay(&id, &s.payer, &1, &h(&s.env, 0)),
        Err(Ok(Error::CaseClosed))
    );
}

// ---------------------------------------------------------------- split math

#[test]
fn cumulative_split_never_drifts() {
    let s = setup();
    // 33.33% victim share and awkward installment sizes.
    let total: i128 = 10_007;
    let id = open_with(&s, 1, total, 3_333);
    let amounts = [1i128, 2, 7, 13, 999, 1, 3, 4_000, 17, 2_500, 1_111];
    let mut sum = 0i128;
    for a in amounts {
        let r = pay(&s, id, &s.payer, a);
        assert_eq!(r.victim_amount + r.court_amount, a);
        assert!(r.victim_amount >= 0 && r.court_amount >= 0);
        sum += a;
        let c = s.client.get_case(&id);
        assert_eq!(c.victim_paid, sum * 3_333 / 10_000);
        assert_eq!(c.victim_paid + c.court_paid, sum);
    }
    let rest = total - sum;
    pay(&s, id, &s.payer, rest);
    let c = s.client.get_case(&id);
    assert_eq!(c.status, CaseStatus::PaidInFull);
    assert_eq!(c.victim_paid, total * 3_333 / 10_000);
    assert_eq!(c.court_paid, total - c.victim_paid);
    assert_eq!(s.token.balance(&s.victim), c.victim_paid);
    assert_eq!(s.token.balance(&s.court), c.court_paid);
}

#[test]
fn all_to_victim_or_all_to_court() {
    let s = setup();
    let a = open_with(&s, 1, 500, 10_000);
    let r = pay(&s, a, &s.payer, 200);
    assert_eq!((r.victim_amount, r.court_amount), (200, 0));

    let b = open_with(&s, 2, 500, 0);
    let r = pay(&s, b, &s.payer, 200);
    assert_eq!((r.victim_amount, r.court_amount), (0, 200));

    assert_eq!(s.token.balance(&s.victim), 200);
    assert_eq!(s.token.balance(&s.court), 200);
}

#[test]
fn tiny_payments_round_victim_share_down_then_catch_up() {
    let s = setup();
    let id = open_with(&s, 1, 3, 5_000);
    // floor(1 * 0.5) = 0 to victim, 1 to court.
    let r = pay(&s, id, &s.payer, 1);
    assert_eq!((r.victim_amount, r.court_amount), (0, 1));
    // floor(2 * 0.5) = 1 victim total, so this one goes to the victim.
    let r = pay(&s, id, &s.payer, 1);
    assert_eq!((r.victim_amount, r.court_amount), (1, 0));
    let r = pay(&s, id, &s.payer, 1);
    assert_eq!((r.victim_amount, r.court_amount), (0, 1));
    let c = s.client.get_case(&id);
    assert_eq!((c.victim_paid, c.court_paid), (1, 2));
}

// ---------------------------------------------------------------- payment errors

#[test]
fn overpayment_is_rejected() {
    let s = setup();
    let id = open(&s, 1, 100);
    pay(&s, id, &s.payer, 60);
    assert_eq!(
        s.client.try_pay(&id, &s.payer, &41, &h(&s.env, 0)),
        Err(Ok(Error::Overpayment))
    );
    assert_eq!(s.client.remaining(&id), 40);
    assert_eq!(s.token.balance(&s.payer), 100_000 - 60);
}

#[test]
fn zero_or_negative_payment_is_rejected() {
    let s = setup();
    let id = open(&s, 1, 100);
    for bad in [0i128, -5] {
        assert_eq!(
            s.client.try_pay(&id, &s.payer, &bad, &h(&s.env, 0)),
            Err(Ok(Error::InvalidAmount))
        );
    }
    assert_eq!(s.client.get_case(&id).receipt_count, 0);
}

#[test]
fn pay_unknown_case_fails() {
    let s = setup();
    assert_eq!(
        s.client.try_pay(&7, &s.payer, &1, &h(&s.env, 0)),
        Err(Ok(Error::CaseNotFound))
    );
}

#[test]
fn payment_without_funds_reverts_everything() {
    let s = setup();
    let id = open(&s, 1, 1_000_000);
    let broke = Address::generate(&s.env);
    s.token_admin.mint(&broke, &10);
    assert!(s.client.try_pay(&id, &broke, &500, &h(&s.env, 0)).is_err());
    let c = s.client.get_case(&id);
    assert_eq!(c.paid, 0);
    assert_eq!(c.receipt_count, 0);
    assert_eq!(s.client.receipt_count(), 0);
    assert_eq!(s.token.balance(&broke), 10);
}

#[test]
fn huge_numbers_return_overflow_not_panic() {
    let s = setup();
    let id = open_with(&s, 1, i128::MAX, 10_000);
    assert_eq!(
        s.client
            .try_pay(&id, &s.payer, &(i128::MAX / 2), &h(&s.env, 0)),
        Err(Ok(Error::Overflow))
    );
}

// ---------------------------------------------------------------- open_case validation

#[test]
fn open_case_validates_inputs() {
    let s = setup();
    let e = &s.env;
    let try_open = |total: i128, bps: u32, payer: &Address, due: Option<u64>, r: u8| {
        s.client.try_open_case(
            &s.clerk,
            &h(e, r),
            payer,
            &s.victim,
            &s.court,
            &total,
            &bps,
            &due,
        )
    };
    assert_eq!(
        try_open(0, 5_000, &s.payer, None, 1),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        try_open(-1, 5_000, &s.payer, None, 1),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        try_open(100, 10_001, &s.payer, None, 1),
        Err(Ok(Error::InvalidShare))
    );
    assert_eq!(
        try_open(100, 5_000, &s.victim, None, 1),
        Err(Ok(Error::InvalidParties))
    );
    assert_eq!(
        try_open(100, 5_000, &s.court, None, 1),
        Err(Ok(Error::InvalidParties))
    );
    assert_eq!(
        try_open(100, 5_000, &s.payer, Some(START), 1),
        Err(Ok(Error::InvalidDueDate))
    );
    assert_eq!(
        try_open(100, 5_000, &s.payer, Some(START + 1), 1),
        Ok(Ok(1))
    );
    assert_eq!(
        try_open(100, 5_000, &s.payer, None, 1),
        Err(Ok(Error::DuplicateCase))
    );
    assert_eq!(s.client.case_count(), 1);
}

#[test]
fn unregistered_clerk_cannot_open() {
    let s = setup();
    let stranger = Address::generate(&s.env);
    let r = s.client.try_open_case(
        &stranger,
        &h(&s.env, 1),
        &s.payer,
        &s.victim,
        &s.court,
        &100,
        &5_000,
        &None,
    );
    assert_eq!(r, Err(Ok(Error::ClerkNotFound)));
}

// ---------------------------------------------------------------- clerk lifecycle

#[test]
fn deactivated_clerk_is_locked_out_but_payments_continue() {
    let s = setup();
    let id = open(&s, 1, 1_000);
    s.client.deactivate_clerk(&s.clerk);
    assert!(!s.client.get_clerk(&s.clerk).active);

    assert_eq!(
        s.client.try_open_case(
            &s.clerk,
            &h(&s.env, 2),
            &s.payer,
            &s.victim,
            &s.court,
            &100,
            &5_000,
            &None
        ),
        Err(Ok(Error::ClerkInactive))
    );
    assert_eq!(
        s.client.try_amend_total(&id, &900, &h(&s.env, 3)),
        Err(Ok(Error::ClerkInactive))
    );
    assert_eq!(
        s.client.try_waive_remainder(&id, &h(&s.env, 3)),
        Err(Ok(Error::ClerkInactive))
    );
    assert_eq!(
        s.client.try_deactivate_clerk(&s.clerk),
        Err(Ok(Error::ClerkInactive))
    );

    // A person paying down their balance is never blocked by a clerk change.
    let r = pay(&s, id, &s.payer, 100);
    assert_eq!(r.remaining_after, 900);
}

#[test]
fn register_twice_fails_and_reactivation_keeps_history() {
    let s = setup();
    open(&s, 1, 100);
    assert_eq!(
        s.client
            .try_register_clerk(&s.clerk, &name(&s.env, "again")),
        Err(Ok(Error::ClerkExists))
    );
    s.client.deactivate_clerk(&s.clerk);
    s.env.ledger().set_timestamp(START + DAY);
    s.client
        .register_clerk(&s.clerk, &name(&s.env, "Renamed office (fictional)"));
    let c = s.client.get_clerk(&s.clerk);
    assert!(c.active);
    assert_eq!(c.cases_opened, 1);
    assert_eq!(c.registered_at, START);
    assert_eq!(c.name, name(&s.env, "Renamed office (fictional)"));
    assert_eq!(
        s.client.try_get_clerk(&Address::generate(&s.env)),
        Err(Ok(Error::ClerkNotFound))
    );
}

#[test]
fn admin_can_reassign_an_open_case() {
    let s = setup();
    let id = open(&s, 1, 1_000);
    let clerk2 = Address::generate(&s.env);

    // Target must be a registered, active clerk.
    assert_eq!(
        s.client.try_reassign_case(&id, &clerk2),
        Err(Ok(Error::ClerkNotFound))
    );
    s.client
        .register_clerk(&clerk2, &name(&s.env, "Second office (fictional)"));
    s.client.deactivate_clerk(&s.clerk);
    s.client.reassign_case(&id, &clerk2);
    assert_eq!(s.client.get_case(&id).clerk, clerk2);

    s.client.amend_total(&id, &800, &h(&s.env, 4));
    assert_eq!(s.env.auths()[0].0, clerk2);
    assert_eq!(s.client.get_case(&id).total_owed, 800);
}

#[test]
fn set_admin_hands_over_control() {
    let s = setup();
    let new_admin = Address::generate(&s.env);
    s.client.set_admin(&new_admin);
    assert_eq!(s.env.auths()[0].0, s.admin);
    assert_eq!(s.client.admin(), new_admin);
    s.client
        .register_clerk(&Address::generate(&s.env), &name(&s.env, "x"));
    assert_eq!(s.env.auths()[0].0, new_admin);
}

// ---------------------------------------------------------------- amend and waive

#[test]
fn amend_total_up_and_down_with_limits() {
    let s = setup();
    let id = open(&s, 1, 1_000);
    pay(&s, id, &s.payer, 300);

    s.client.amend_total(&id, &1_200, &h(&s.env, 5));
    let last = s.env.events().all().events().last().unwrap().clone();
    let expected = AmendedEvent {
        case_id: id,
        old_total: 1_000,
        new_total: 1_200,
        reason_hash: h(&s.env, 5),
    };
    assert_eq!(last, expected.to_xdr(&s.env, &s.contract));
    assert_eq!(s.client.remaining(&id), 900);

    s.client.amend_total(&id, &500, &h(&s.env, 6));
    assert_eq!(s.client.remaining(&id), 200);
    assert_eq!(s.client.get_case(&id).amendments, 2);

    assert_eq!(
        s.client.try_amend_total(&id, &299, &h(&s.env, 7)),
        Err(Ok(Error::BelowPaid))
    );
    assert_eq!(
        s.client.try_amend_total(&id, &500, &h(&s.env, 7)),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        s.client.try_amend_total(&id, &0, &h(&s.env, 7)),
        Err(Ok(Error::InvalidAmount))
    );
}

#[test]
fn amend_to_exactly_paid_closes_the_case() {
    let s = setup();
    let id = open(&s, 1, 1_000);
    pay(&s, id, &s.payer, 400);
    s.env.ledger().set_timestamp(START + 3 * DAY);
    s.client.amend_total(&id, &400, &h(&s.env, 8));

    let last = s.env.events().all().events().last().unwrap().clone();
    let expected = PaidFullEvent {
        case_id: id,
        case_ref: h(&s.env, 1),
        total_owed: 400,
        receipt_count: 1,
        paid_in_full_at: START + 3 * DAY,
    };
    assert_eq!(last, expected.to_xdr(&s.env, &s.contract));
    let cert = s.client.certificate(&id);
    assert_eq!(cert.status, CaseStatus::PaidInFull);
    assert_eq!(cert.paid, 400);
}

#[test]
fn waive_remainder_settles_the_case() {
    let s = setup();
    let id = open(&s, 1, 1_000);
    pay(&s, id, &s.payer, 250);
    s.env.ledger().set_timestamp(START + 10 * DAY);
    assert_eq!(s.client.waive_remainder(&id, &h(&s.env, 2)), 750);

    let last = s.env.events().all().events().last().unwrap().clone();
    let expected = WaivedEvent {
        case_id: id,
        waived_amount: 750,
        paid: 250,
        reason_hash: h(&s.env, 2),
    };
    assert_eq!(last, expected.to_xdr(&s.env, &s.contract));

    let cert = s.client.certificate(&id);
    assert_eq!(cert.status, CaseStatus::Waived);
    assert_eq!(cert.waived_amount, 750);
    assert_eq!(cert.waived_at, START + 10 * DAY);
    assert_eq!(cert.paid_in_full_at, 0);

    assert_eq!(
        s.client.try_pay(&id, &s.payer, &1, &h(&s.env, 0)),
        Err(Ok(Error::CaseClosed))
    );
    assert_eq!(
        s.client.try_amend_total(&id, &900, &h(&s.env, 0)),
        Err(Ok(Error::CaseClosed))
    );
    assert_eq!(
        s.client.try_waive_remainder(&id, &h(&s.env, 0)),
        Err(Ok(Error::CaseClosed))
    );
    let clerk2 = Address::generate(&s.env);
    s.client.register_clerk(&clerk2, &name(&s.env, "x"));
    assert_eq!(
        s.client.try_reassign_case(&id, &clerk2),
        Err(Ok(Error::CaseClosed))
    );
}

#[test]
fn open_case_has_no_certificate() {
    let s = setup();
    let id = open(&s, 1, 1_000);
    pay(&s, id, &s.payer, 999);
    assert_eq!(s.client.try_certificate(&id), Err(Ok(Error::NotSettled)));
    assert_eq!(
        s.client.try_certificate_by_ref(&h(&s.env, 1)),
        Err(Ok(Error::NotSettled))
    );
    assert_eq!(
        s.client.try_certificate_by_ref(&h(&s.env, 77)),
        Err(Ok(Error::CaseNotFound))
    );
    assert_eq!(s.client.try_certificate(&42), Err(Ok(Error::CaseNotFound)));
}

// ---------------------------------------------------------------- receipts and paging

#[test]
fn receipts_page_per_case_and_ids_are_global() {
    let s = setup();
    let a = open(&s, 1, 10_000);
    let b = open(&s, 2, 10_000);
    for i in 1..=5i128 {
        pay(&s, a, &s.payer, i * 10);
        pay(&s, b, &s.family, i);
    }
    assert_eq!(s.client.receipt_count(), 10);

    let page1 = s.client.receipts(&a, &1, &2);
    assert_eq!(page1.len(), 2);
    assert_eq!(page1.get(0).unwrap().amount, 10);
    assert_eq!(page1.get(0).unwrap().id, 1);
    assert_eq!(page1.get(1).unwrap().amount, 20);
    assert_eq!(page1.get(1).unwrap().id, 3);

    let page3 = s.client.receipts(&a, &5, &2);
    assert_eq!(page3.len(), 1);
    assert_eq!(page3.get(0).unwrap().index, 5);
    assert_eq!(s.client.receipts(&a, &6, &2).len(), 0);
    // start 0 is treated as 1, and limit is capped at 25.
    assert_eq!(s.client.receipts(&b, &0, &1_000).len(), 5);

    let r = s.client.get_receipt(&4);
    assert_eq!(r.case_id, b);
    assert_eq!(r.from, s.family);
    assert_eq!(
        s.client.try_get_receipt(&11),
        Err(Ok(Error::ReceiptNotFound))
    );
    assert_eq!(
        s.client.try_receipts(&9, &1, &5),
        Err(Ok(Error::CaseNotFound))
    );
}

#[test]
fn list_cases_pages_and_caps() {
    let s = setup();
    for i in 1..=30u8 {
        open(&s, i, 100);
    }
    assert_eq!(s.client.case_count(), 30);
    assert_eq!(s.client.list_cases(&1, &10).len(), 10);
    assert_eq!(s.client.list_cases(&0, &100).len(), 25);
    let tail = s.client.list_cases(&28, &10);
    assert_eq!(tail.len(), 3);
    assert_eq!(tail.get(0).unwrap().id, 28);
    assert_eq!(s.client.list_cases(&31, &10).len(), 0);
}

// ---------------------------------------------------------------- auth

#[test]
fn each_call_requires_the_right_signer() {
    let s = setup();
    assert_eq!(s.env.auths()[0].0, s.admin); // register_clerk in setup

    let id = open(&s, 1, 1_000);
    let auths = s.env.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(auths[0].0, s.clerk);

    s.client.pay(&id, &s.family, &100, &h(&s.env, 3));
    let auths = s.env.auths();
    assert_eq!(auths[0].0, s.family);
    match &auths[0].1.function {
        AuthorizedFunction::Contract((addr, func, args)) => {
            assert_eq!(addr, &s.contract);
            assert_eq!(func, &Symbol::new(&s.env, "pay"));
            let expected: soroban_sdk::Vec<soroban_sdk::Val> =
                (id, s.family.clone(), 100i128, h(&s.env, 3)).into_val(&s.env);
            assert_eq!(args, &expected);
        }
        _ => panic!("unexpected auth"),
    }

    s.client.amend_total(&id, &900, &h(&s.env, 4));
    assert_eq!(s.env.auths()[0].0, s.clerk);
    s.client.waive_remainder(&id, &h(&s.env, 4));
    assert_eq!(s.env.auths()[0].0, s.clerk);
    s.client.deactivate_clerk(&s.clerk);
    assert_eq!(s.env.auths()[0].0, s.admin);
}

#[test]
fn pay_without_signature_fails() {
    let s = setup();
    let id = open(&s, 1, 1_000);
    s.env.set_auths(&[]);
    assert!(s
        .client
        .try_pay(&id, &s.payer, &100, &h(&s.env, 0))
        .is_err());
    assert_eq!(s.client.get_case(&id).paid, 0);
    assert_eq!(s.token.balance(&s.payer), 100_000);
}

#[test]
fn someone_else_cannot_pay_from_the_payers_account() {
    let s = setup();
    let id = open(&s, 1, 1_000);
    let thief = Address::generate(&s.env);
    // Only the thief signs, but the call names the payer's account as `from`.
    let r = s
        .client
        .mock_auths(&[MockAuth {
            address: &thief,
            invoke: &MockAuthInvoke {
                contract: &s.contract,
                fn_name: "pay",
                args: (id, s.payer.clone(), 100i128, h(&s.env, 0)).into_val(&s.env),
                sub_invokes: &[],
            },
        }])
        .try_pay(&id, &s.payer, &100, &h(&s.env, 0));
    assert!(r.is_err());
    assert_eq!(s.token.balance(&s.payer), 100_000);
}

#[test]
fn only_admin_registers_clerks() {
    let s = setup();
    let impostor = Address::generate(&s.env);
    let new_clerk = Address::generate(&s.env);
    let label = name(&s.env, "Fake office");
    let r = s
        .client
        .mock_auths(&[MockAuth {
            address: &impostor,
            invoke: &MockAuthInvoke {
                contract: &s.contract,
                fn_name: "register_clerk",
                args: (new_clerk.clone(), label.clone()).into_val(&s.env),
                sub_invokes: &[],
            },
        }])
        .try_register_clerk(&new_clerk, &label);
    assert!(r.is_err());
    assert_eq!(
        s.client.try_get_clerk(&new_clerk),
        Err(Ok(Error::ClerkNotFound))
    );
}

#[test]
fn another_clerk_cannot_amend_or_waive_my_case() {
    let s = setup();
    let id = open(&s, 1, 1_000);
    let other = Address::generate(&s.env);
    s.client
        .register_clerk(&other, &name(&s.env, "Other office (fictional)"));

    let r = s
        .client
        .mock_auths(&[MockAuth {
            address: &other,
            invoke: &MockAuthInvoke {
                contract: &s.contract,
                fn_name: "amend_total",
                args: (id, 1i128, h(&s.env, 1)).into_val(&s.env),
                sub_invokes: &[],
            },
        }])
        .try_amend_total(&id, &1, &h(&s.env, 1));
    assert!(r.is_err());

    let r = s
        .client
        .mock_auths(&[MockAuth {
            address: &other,
            invoke: &MockAuthInvoke {
                contract: &s.contract,
                fn_name: "waive_remainder",
                args: (id, h(&s.env, 1)).into_val(&s.env),
                sub_invokes: &[],
            },
        }])
        .try_waive_remainder(&id, &h(&s.env, 1));
    assert!(r.is_err());
    assert_eq!(s.client.get_case(&id).status, CaseStatus::Open);
    assert_eq!(s.client.get_case(&id).total_owed, 1_000);
}

#[test]
fn open_case_without_clerk_signature_fails() {
    let env = Env::default();
    let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
    let admin = Address::generate(&env);
    let contract = env.register(RestitutionLedger, (admin, sac.address()));
    let client = RestitutionLedgerClient::new(&env, &contract);
    let clerk = Address::generate(&env);
    env.mock_all_auths();
    client.register_clerk(&clerk, &String::from_str(&env, "Office"));
    env.set_auths(&[]);
    let r = client.try_open_case(
        &clerk,
        &BytesN::from_array(&env, &[1; 32]),
        &Address::generate(&env),
        &Address::generate(&env),
        &Address::generate(&env),
        &100,
        &5_000,
        &None,
    );
    assert!(r.is_err());
    assert_eq!(client.case_count(), 0);
}

// ---------------------------------------------------------------- compiled wasm

/// Runs a short story against the committed release wasm in `artifacts/`
/// (the exact bytes the deploy script uploads). Skips if it is missing.
#[test]
fn compiled_wasm_smoke() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../artifacts/restitution_ledger.wasm");
    let Ok(wasm) = std::fs::read(&path) else {
        std::println!("skipping: {} not built", path.display());
        return;
    };

    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(START);
    let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
    let token = TokenClient::new(&env, &sac.address());
    StellarAssetClient::new(&env, &sac.address());
    let admin = Address::generate(&env);
    let contract = env.register(wasm.as_slice(), (admin.clone(), sac.address()));
    let client = RestitutionLedgerClient::new(&env, &contract);
    assert_eq!(client.admin(), admin);

    let clerk = Address::generate(&env);
    let payer = Address::generate(&env);
    let victim = Address::generate(&env);
    let court = Address::generate(&env);
    StellarAssetClient::new(&env, &sac.address()).mint(&payer, &1_000);
    client.register_clerk(&clerk, &String::from_str(&env, "Office"));
    let r = BytesN::from_array(&env, &[3; 32]);
    let id = client.open_case(&clerk, &r, &payer, &victim, &court, &300, &5_000, &None);
    client.pay(&id, &payer, &101, &BytesN::from_array(&env, &[0; 32]));
    client.pay(&id, &payer, &199, &BytesN::from_array(&env, &[0; 32]));
    assert_eq!(token.balance(&victim), 150);
    assert_eq!(token.balance(&court), 150);
    assert_eq!(token.balance(&contract), 0);
    let cert = client.certificate_by_ref(&r);
    assert_eq!(cert.status, CaseStatus::PaidInFull);
    assert_eq!(cert.receipt_count, 2);
    assert_eq!(client.receipts(&id, &1, &10).len(), 2);
}
