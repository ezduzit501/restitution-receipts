//! # Restitution Ledger
//!
//! Pay the court. Keep the proof.
//!
//! People who owe court fines and restitution often pay in many small
//! installments over years. Later, a record-sealing petition, a probation
//! officer or an employer asks for proof that every dollar was paid. This
//! contract makes that proof a public, checkable record on Stellar.
//!
//! * The admin registers clerk offices. A registered clerk opens a case:
//!   a 32-byte hash of the docket reference (never the docket number
//!   itself), the payer of record, the victim, the court, the total owed and
//!   the victim's share in basis points.
//! * Anyone can pay toward a case (the payer, or family paying for them).
//!   The contract holds no money. In the same call it sends the victim share
//!   straight to the victim and the rest straight to the court, and writes a
//!   numbered receipt.
//! * The victim share is the floor of the cumulative split, so after any
//!   number of payments the victim has exactly `floor(paid * bps / 10000)`
//!   and the court has the rest. Every receipt adds up to the cent.
//! * When the balance hits zero the case is `PaidInFull` and a `paid_full`
//!   event fires. `certificate` and `certificate_by_ref` return a compact
//!   proof that anyone can check by contract ID.
//! * A clerk can amend the total (never below what was paid) or waive the
//!   remainder, each with a hash of the written reason.
//!
//! Not legal advice. This contract does not decide what a person owes; the
//! court does. It records what was paid and where it went.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, BytesN,
    Env, String, Vec,
};

/// Persistent entries are bumped to this many ledgers when they drop below
/// [`TTL_THRESHOLD`].
const TTL_EXTEND_TO: u32 = 500_000;
const TTL_THRESHOLD: u32 = 100_000;
/// Maximum page size for [`RestitutionLedger::receipts`] and
/// [`RestitutionLedger::list_cases`].
const MAX_PAGE: u32 = 25;
/// 100% in basis points.
const BPS_DENOM: i128 = 10_000;

// ---------------------------------------------------------------- types

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CaseStatus {
    /// Balance remaining. Accepting payments.
    Open,
    /// Every dollar owed was paid. Final.
    PaidInFull,
    /// The clerk waived the remainder. Final.
    Waived,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Clerk {
    pub address: Address,
    /// Office name, for example "Example County Circuit Clerk".
    pub name: String,
    pub active: bool,
    pub registered_at: u64,
    pub cases_opened: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Case {
    pub id: u32,
    /// SHA-256 of a salted docket reference. Never the docket number itself.
    pub case_ref: BytesN<32>,
    /// Clerk office that opened the case and may amend or waive it.
    pub clerk: Address,
    /// Person who owes. Receipts name them as payer of record.
    pub payer: Address,
    pub victim: Address,
    pub court: Address,
    pub total_owed: i128,
    pub paid: i128,
    pub victim_paid: i128,
    pub court_paid: i128,
    /// Victim share of every payment, in basis points (0 to 10000).
    pub victim_bps: u32,
    pub due_date: Option<u64>,
    pub opened_at: u64,
    pub status: CaseStatus,
    pub receipt_count: u32,
    /// Ledger timestamp when the balance reached zero. 0 if not paid in full.
    pub paid_in_full_at: u64,
    /// Ledger timestamp of a waiver. 0 if not waived.
    pub waived_at: u64,
    /// Balance that was waived. 0 if not waived.
    pub waived_amount: i128,
    pub amendments: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Receipt {
    /// Global receipt number, starting at 1.
    pub id: u64,
    pub case_id: u32,
    /// Position of this receipt within its case, starting at 1.
    pub index: u32,
    /// The person who owes (the case payer), whoever actually paid.
    pub payer_of_record: Address,
    /// The account that signed and sent the money.
    pub from: Address,
    pub amount: i128,
    pub victim_amount: i128,
    pub court_amount: i128,
    pub remaining_after: i128,
    /// Ledger timestamp of the payment.
    pub paid_at: u64,
    pub ledger: u32,
    /// Hash of an off-chain memo (money order number, note). Zero if none.
    pub memo_hash: BytesN<32>,
}

/// Compact proof that a case is settled, for a sealing petition or an
/// employer to check against this contract ID.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Certificate {
    pub case_id: u32,
    pub case_ref: BytesN<32>,
    pub status: CaseStatus,
    pub clerk: Address,
    pub total_owed: i128,
    pub paid: i128,
    pub victim_paid: i128,
    pub court_paid: i128,
    pub waived_amount: i128,
    pub receipt_count: u32,
    pub paid_in_full_at: u64,
    pub waived_at: u64,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// No case with that id or reference.
    CaseNotFound = 1,
    /// Address is not a registered clerk.
    ClerkNotFound = 2,
    /// Clerk was deactivated by the admin.
    ClerkInactive = 3,
    /// Clerk is already registered and active.
    ClerkExists = 4,
    /// Amount or total must be greater than zero (and differ from the old total).
    InvalidAmount = 5,
    /// Victim share must be 0 to 10000 basis points.
    InvalidShare = 6,
    /// Due date must be in the future.
    InvalidDueDate = 7,
    /// Case is PaidInFull or Waived. No more changes.
    CaseClosed = 8,
    /// Payment is larger than the remaining balance.
    Overpayment = 9,
    /// New total would be below what has already been paid.
    BelowPaid = 10,
    /// Case is still open, so there is no certificate yet.
    NotSettled = 11,
    /// A case with this reference already exists.
    DuplicateCase = 12,
    /// No receipt with that id.
    ReceiptNotFound = 13,
    /// The payer cannot also be the victim or the court.
    InvalidParties = 14,
    /// Arithmetic overflow.
    Overflow = 15,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    /// Instance: admin address.
    Admin,
    /// Instance: payment token (SEP-41).
    Token,
    /// Instance: number of cases opened (last case id).
    CaseCount,
    /// Instance: number of receipts written (last receipt id).
    ReceiptCount,
    /// Persistent: clerk office by address.
    Clerk(Address),
    /// Persistent: case by id.
    Case(u32),
    /// Persistent: case id by case reference hash.
    CaseRef(BytesN<32>),
    /// Persistent: receipt by global id.
    Receipt(u64),
    /// Persistent: receipt id by (case id, index within case).
    CaseReceipt(u32, u32),
}

// ---------------------------------------------------------------- events

/// Topics: `["admin_set"]`.
#[contractevent(topics = ["admin_set"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminSetEvent {
    pub old_admin: Address,
    pub new_admin: Address,
}

/// Topics: `["clerk_on", clerk]`. Registered or reactivated.
#[contractevent(topics = ["clerk_on"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ClerkOnEvent {
    #[topic]
    pub clerk: Address,
    pub name: String,
}

/// Topics: `["clerk_off", clerk]`.
#[contractevent(topics = ["clerk_off"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ClerkOffEvent {
    #[topic]
    pub clerk: Address,
}

/// Topics: `["opened", case_id]`.
#[contractevent(topics = ["opened"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OpenedEvent {
    #[topic]
    pub case_id: u32,
    pub case_ref: BytesN<32>,
    pub clerk: Address,
    pub payer: Address,
    pub victim: Address,
    pub court: Address,
    pub total_owed: i128,
    pub victim_bps: u32,
}

/// Topics: `["payment", case_id, from]`.
#[contractevent(topics = ["payment"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaymentEvent {
    #[topic]
    pub case_id: u32,
    #[topic]
    pub from: Address,
    pub receipt_id: u64,
    pub amount: i128,
    pub victim_amount: i128,
    pub court_amount: i128,
    pub remaining_after: i128,
}

/// Topics: `["paid_full", case_id]`.
#[contractevent(topics = ["paid_full"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaidFullEvent {
    #[topic]
    pub case_id: u32,
    pub case_ref: BytesN<32>,
    pub total_owed: i128,
    pub receipt_count: u32,
    pub paid_in_full_at: u64,
}

/// Topics: `["amended", case_id]`.
#[contractevent(topics = ["amended"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AmendedEvent {
    #[topic]
    pub case_id: u32,
    pub old_total: i128,
    pub new_total: i128,
    pub reason_hash: BytesN<32>,
}

/// Topics: `["waived", case_id]`.
#[contractevent(topics = ["waived"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WaivedEvent {
    #[topic]
    pub case_id: u32,
    pub waived_amount: i128,
    pub paid: i128,
    pub reason_hash: BytesN<32>,
}

/// Topics: `["reassign", case_id]`.
#[contractevent(topics = ["reassign"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReassignedEvent {
    #[topic]
    pub case_id: u32,
    pub old_clerk: Address,
    pub new_clerk: Address,
}

// ---------------------------------------------------------------- storage helpers

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn get_persistent<V: soroban_sdk::TryFromVal<Env, soroban_sdk::Val>>(
    env: &Env,
    key: &DataKey,
) -> Option<V> {
    let v = env.storage().persistent().get::<_, V>(key);
    if v.is_some() {
        env.storage()
            .persistent()
            .extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND_TO);
    }
    v
}

fn set_persistent<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(env: &Env, key: &DataKey, v: &V) {
    env.storage().persistent().set(key, v);
    env.storage()
        .persistent()
        .extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn admin(env: &Env) -> Address {
    env.storage().instance().get(&DataKey::Admin).unwrap()
}

fn load_case(env: &Env, id: u32) -> Result<Case, Error> {
    get_persistent(env, &DataKey::Case(id)).ok_or(Error::CaseNotFound)
}

fn save_case(env: &Env, case: &Case) {
    set_persistent(env, &DataKey::Case(case.id), case);
}

fn load_clerk(env: &Env, clerk: &Address) -> Result<Clerk, Error> {
    get_persistent(env, &DataKey::Clerk(clerk.clone())).ok_or(Error::ClerkNotFound)
}

/// Loads the clerk, requires their signature and that they are active.
fn active_clerk(env: &Env, clerk: &Address) -> Result<Clerk, Error> {
    clerk.require_auth();
    let c = load_clerk(env, clerk)?;
    if !c.active {
        return Err(Error::ClerkInactive);
    }
    Ok(c)
}

fn next_counter(env: &Env, key: &DataKey) -> Result<u64, Error> {
    let n: u64 = env.storage().instance().get::<_, u64>(key).unwrap_or(0);
    let n = n.checked_add(1).ok_or(Error::Overflow)?;
    env.storage().instance().set(key, &n);
    Ok(n)
}

fn token_client(env: &Env) -> token::Client<'_> {
    let addr: Address = env.storage().instance().get(&DataKey::Token).unwrap();
    token::Client::new(env, &addr)
}

fn remaining_of(case: &Case) -> i128 {
    case.total_owed - case.paid
}

/// Victim share owed after `paid` has been paid in total: floor(paid * bps / 10000).
fn victim_share(paid: i128, bps: u32) -> Result<i128, Error> {
    paid.checked_mul(bps as i128)
        .map(|v| v / BPS_DENOM)
        .ok_or(Error::Overflow)
}

fn mark_paid_in_full(env: &Env, case: &mut Case) {
    let now = env.ledger().timestamp();
    case.status = CaseStatus::PaidInFull;
    case.paid_in_full_at = now;
    PaidFullEvent {
        case_id: case.id,
        case_ref: case.case_ref.clone(),
        total_owed: case.total_owed,
        receipt_count: case.receipt_count,
        paid_in_full_at: now,
    }
    .publish(env);
}

fn certificate_of(case: &Case) -> Result<Certificate, Error> {
    if case.status == CaseStatus::Open {
        return Err(Error::NotSettled);
    }
    Ok(Certificate {
        case_id: case.id,
        case_ref: case.case_ref.clone(),
        status: case.status,
        clerk: case.clerk.clone(),
        total_owed: case.total_owed,
        paid: case.paid,
        victim_paid: case.victim_paid,
        court_paid: case.court_paid,
        waived_amount: case.waived_amount,
        receipt_count: case.receipt_count,
        paid_in_full_at: case.paid_in_full_at,
        waived_at: case.waived_at,
    })
}

// ---------------------------------------------------------------- contract

#[contract]
pub struct RestitutionLedger;

#[contractimpl]
impl RestitutionLedger {
    /// `admin` registers clerk offices. `token` is the SEP-41 token payments
    /// are made in (the native XLM Stellar Asset Contract in the demo).
    pub fn __constructor(env: Env, admin: Address, token: Address) {
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Token, &token);
        bump_instance(&env);
    }

    // ------------------------------------------------------------ admin

    /// Hands the admin role to `new_admin`. Current admin signs.
    pub fn set_admin(env: Env, new_admin: Address) {
        let old_admin = admin(&env);
        old_admin.require_auth();
        env.storage().instance().set(&DataKey::Admin, &new_admin);
        bump_instance(&env);
        AdminSetEvent {
            old_admin,
            new_admin,
        }
        .publish(&env);
    }

    /// Registers a clerk office, or reactivates a deactivated one with a new
    /// name. Admin signs.
    pub fn register_clerk(env: Env, clerk: Address, name: String) -> Result<(), Error> {
        admin(&env).require_auth();
        let key = DataKey::Clerk(clerk.clone());
        let record = match get_persistent::<Clerk>(&env, &key) {
            Some(c) if c.active => return Err(Error::ClerkExists),
            Some(mut c) => {
                c.active = true;
                c.name = name.clone();
                c
            }
            None => Clerk {
                address: clerk.clone(),
                name: name.clone(),
                active: true,
                registered_at: env.ledger().timestamp(),
                cases_opened: 0,
            },
        };
        set_persistent(&env, &key, &record);
        bump_instance(&env);
        ClerkOnEvent { clerk, name }.publish(&env);
        Ok(())
    }

    /// Deactivates a clerk office. It can no longer open, amend or waive
    /// cases. Payments on its open cases still work. Admin signs.
    pub fn deactivate_clerk(env: Env, clerk: Address) -> Result<(), Error> {
        admin(&env).require_auth();
        let mut c = load_clerk(&env, &clerk)?;
        if !c.active {
            return Err(Error::ClerkInactive);
        }
        c.active = false;
        set_persistent(&env, &DataKey::Clerk(clerk.clone()), &c);
        bump_instance(&env);
        ClerkOffEvent { clerk }.publish(&env);
        Ok(())
    }

    /// Moves an open case to another active clerk office, for example after
    /// the first office was deactivated. Admin signs.
    pub fn reassign_case(env: Env, case_id: u32, new_clerk: Address) -> Result<(), Error> {
        admin(&env).require_auth();
        let mut case = load_case(&env, case_id)?;
        if case.status != CaseStatus::Open {
            return Err(Error::CaseClosed);
        }
        let c = load_clerk(&env, &new_clerk)?;
        if !c.active {
            return Err(Error::ClerkInactive);
        }
        let old_clerk = case.clerk.clone();
        case.clerk = new_clerk.clone();
        save_case(&env, &case);
        bump_instance(&env);
        ReassignedEvent {
            case_id,
            old_clerk,
            new_clerk,
        }
        .publish(&env);
        Ok(())
    }

    // ------------------------------------------------------------ clerk

    /// Opens a case and returns its id (ids start at 1). Clerk signs.
    ///
    /// `case_ref` is the SHA-256 of a salted docket reference. `victim_bps`
    /// is the victim's share of every payment in basis points; the court gets
    /// the rest. `due_date` is an optional ledger timestamp.
    #[allow(clippy::too_many_arguments)]
    pub fn open_case(
        env: Env,
        clerk: Address,
        case_ref: BytesN<32>,
        payer: Address,
        victim: Address,
        court: Address,
        total_owed: i128,
        victim_bps: u32,
        due_date: Option<u64>,
    ) -> Result<u32, Error> {
        let mut clerk_rec = active_clerk(&env, &clerk)?;
        if total_owed <= 0 {
            return Err(Error::InvalidAmount);
        }
        if victim_bps as i128 > BPS_DENOM {
            return Err(Error::InvalidShare);
        }
        if payer == victim || payer == court {
            return Err(Error::InvalidParties);
        }
        let now = env.ledger().timestamp();
        if let Some(d) = due_date {
            if d <= now {
                return Err(Error::InvalidDueDate);
            }
        }
        let ref_key = DataKey::CaseRef(case_ref.clone());
        if env.storage().persistent().has(&ref_key) {
            return Err(Error::DuplicateCase);
        }

        let id = next_counter(&env, &DataKey::CaseCount)?;
        let id: u32 = u32::try_from(id).map_err(|_| Error::Overflow)?;
        let case = Case {
            id,
            case_ref: case_ref.clone(),
            clerk: clerk.clone(),
            payer: payer.clone(),
            victim: victim.clone(),
            court: court.clone(),
            total_owed,
            paid: 0,
            victim_paid: 0,
            court_paid: 0,
            victim_bps,
            due_date,
            opened_at: now,
            status: CaseStatus::Open,
            receipt_count: 0,
            paid_in_full_at: 0,
            waived_at: 0,
            waived_amount: 0,
            amendments: 0,
        };
        save_case(&env, &case);
        set_persistent(&env, &ref_key, &id);
        clerk_rec.cases_opened = clerk_rec.cases_opened.saturating_add(1);
        set_persistent(&env, &DataKey::Clerk(clerk.clone()), &clerk_rec);
        bump_instance(&env);

        OpenedEvent {
            case_id: id,
            case_ref,
            clerk,
            payer,
            victim,
            court,
            total_owed,
            victim_bps,
        }
        .publish(&env);
        Ok(id)
    }

    /// Changes the total owed, for example after a court order. The new total
    /// cannot be below what was already paid. If it equals what was paid, the
    /// case becomes PaidInFull. The case's clerk signs.
    pub fn amend_total(
        env: Env,
        case_id: u32,
        new_total: i128,
        reason_hash: BytesN<32>,
    ) -> Result<(), Error> {
        let mut case = load_case(&env, case_id)?;
        active_clerk(&env, &case.clerk)?;
        if case.status != CaseStatus::Open {
            return Err(Error::CaseClosed);
        }
        if new_total <= 0 || new_total == case.total_owed {
            return Err(Error::InvalidAmount);
        }
        if new_total < case.paid {
            return Err(Error::BelowPaid);
        }
        let old_total = case.total_owed;
        case.total_owed = new_total;
        case.amendments = case.amendments.saturating_add(1);
        AmendedEvent {
            case_id,
            old_total,
            new_total,
            reason_hash,
        }
        .publish(&env);
        if remaining_of(&case) == 0 {
            mark_paid_in_full(&env, &mut case);
        }
        save_case(&env, &case);
        bump_instance(&env);
        Ok(())
    }

    /// Waives the remaining balance. The case becomes Waived. The case's
    /// clerk signs. Returns the amount waived.
    pub fn waive_remainder(env: Env, case_id: u32, reason_hash: BytesN<32>) -> Result<i128, Error> {
        let mut case = load_case(&env, case_id)?;
        active_clerk(&env, &case.clerk)?;
        if case.status != CaseStatus::Open {
            return Err(Error::CaseClosed);
        }
        let waived = remaining_of(&case);
        case.status = CaseStatus::Waived;
        case.waived_amount = waived;
        case.waived_at = env.ledger().timestamp();
        save_case(&env, &case);
        bump_instance(&env);
        WaivedEvent {
            case_id,
            waived_amount: waived,
            paid: case.paid,
            reason_hash,
        }
        .publish(&env);
        Ok(waived)
    }

    // ------------------------------------------------------------ payments

    /// Pays `amount` toward a case. `from` signs and can be the payer or
    /// anyone paying for them. The victim share goes straight to the victim
    /// and the rest straight to the court in this same call; the contract
    /// holds nothing. Returns the receipt.
    pub fn pay(
        env: Env,
        case_id: u32,
        from: Address,
        amount: i128,
        memo_hash: BytesN<32>,
    ) -> Result<Receipt, Error> {
        from.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let mut case = load_case(&env, case_id)?;
        if case.status != CaseStatus::Open {
            return Err(Error::CaseClosed);
        }
        let remaining = remaining_of(&case);
        if amount > remaining {
            return Err(Error::Overpayment);
        }

        let paid_after = case.paid.checked_add(amount).ok_or(Error::Overflow)?;
        let victim_after = victim_share(paid_after, case.victim_bps)?;
        let victim_amount = victim_after - case.victim_paid;
        let court_amount = amount - victim_amount;

        let tok = token_client(&env);
        if victim_amount > 0 {
            tok.transfer(&from, &case.victim, &victim_amount);
        }
        if court_amount > 0 {
            tok.transfer(&from, &case.court, &court_amount);
        }

        case.paid = paid_after;
        case.victim_paid = victim_after;
        case.court_paid = case
            .court_paid
            .checked_add(court_amount)
            .ok_or(Error::Overflow)?;
        case.receipt_count = case.receipt_count.checked_add(1).ok_or(Error::Overflow)?;
        let remaining_after = remaining_of(&case);

        let receipt_id = next_counter(&env, &DataKey::ReceiptCount)?;
        let receipt = Receipt {
            id: receipt_id,
            case_id,
            index: case.receipt_count,
            payer_of_record: case.payer.clone(),
            from: from.clone(),
            amount,
            victim_amount,
            court_amount,
            remaining_after,
            paid_at: env.ledger().timestamp(),
            ledger: env.ledger().sequence(),
            memo_hash,
        };
        set_persistent(&env, &DataKey::Receipt(receipt_id), &receipt);
        set_persistent(
            &env,
            &DataKey::CaseReceipt(case_id, case.receipt_count),
            &receipt_id,
        );

        PaymentEvent {
            case_id,
            from,
            receipt_id,
            amount,
            victim_amount,
            court_amount,
            remaining_after,
        }
        .publish(&env);

        if remaining_after == 0 {
            mark_paid_in_full(&env, &mut case);
        }
        save_case(&env, &case);
        bump_instance(&env);
        Ok(receipt)
    }

    // ------------------------------------------------------------ reads

    pub fn admin(env: Env) -> Address {
        admin(&env)
    }

    pub fn token(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Token).unwrap()
    }

    pub fn get_clerk(env: Env, clerk: Address) -> Result<Clerk, Error> {
        load_clerk(&env, &clerk)
    }

    pub fn get_case(env: Env, case_id: u32) -> Result<Case, Error> {
        load_case(&env, case_id)
    }

    /// Case id for a case reference hash.
    pub fn case_id_by_ref(env: Env, case_ref: BytesN<32>) -> Result<u32, Error> {
        get_persistent(&env, &DataKey::CaseRef(case_ref)).ok_or(Error::CaseNotFound)
    }

    /// Balance still owed on a case.
    pub fn remaining(env: Env, case_id: u32) -> Result<i128, Error> {
        Ok(remaining_of(&load_case(&env, case_id)?))
    }

    /// Number of cases opened (also the highest case id).
    pub fn case_count(env: Env) -> u32 {
        env.storage()
            .instance()
            .get::<_, u64>(&DataKey::CaseCount)
            .unwrap_or(0) as u32
    }

    /// Number of receipts written across all cases (also the highest receipt id).
    pub fn receipt_count(env: Env) -> u64 {
        env.storage()
            .instance()
            .get::<_, u64>(&DataKey::ReceiptCount)
            .unwrap_or(0)
    }

    /// Cases with ids `start..start+limit` that exist. `limit` is capped at 25.
    pub fn list_cases(env: Env, start: u32, limit: u32) -> Vec<Case> {
        let limit = limit.min(MAX_PAGE);
        let count = Self::case_count(env.clone());
        let mut out = Vec::new(&env);
        let end = start.max(1).saturating_add(limit);
        let mut id = start.max(1);
        while id < end && id <= count {
            if let Ok(c) = load_case(&env, id) {
                out.push_back(c);
            }
            id += 1;
        }
        out
    }

    pub fn get_receipt(env: Env, receipt_id: u64) -> Result<Receipt, Error> {
        get_persistent(&env, &DataKey::Receipt(receipt_id)).ok_or(Error::ReceiptNotFound)
    }

    /// Receipts of one case, oldest first. `start` is the index within the
    /// case (1 is the first payment). `limit` is capped at 25.
    pub fn receipts(env: Env, case_id: u32, start: u32, limit: u32) -> Result<Vec<Receipt>, Error> {
        let case = load_case(&env, case_id)?;
        let limit = limit.min(MAX_PAGE);
        let mut out = Vec::new(&env);
        let mut i = start.max(1);
        let end = i.saturating_add(limit);
        while i < end && i <= case.receipt_count {
            if let Some(rid) = get_persistent::<u64>(&env, &DataKey::CaseReceipt(case_id, i)) {
                if let Some(r) = get_persistent::<Receipt>(&env, &DataKey::Receipt(rid)) {
                    out.push_back(r);
                }
            }
            i += 1;
        }
        Ok(out)
    }

    /// Proof that a case is settled (PaidInFull or Waived). Fails with
    /// `NotSettled` while a balance is still open.
    pub fn certificate(env: Env, case_id: u32) -> Result<Certificate, Error> {
        certificate_of(&load_case(&env, case_id)?)
    }

    /// Same as [`Self::certificate`], looked up by case reference hash. A
    /// verifier who knows the docket reference and salt can hash it and
    /// check without knowing the case id.
    pub fn certificate_by_ref(env: Env, case_ref: BytesN<32>) -> Result<Certificate, Error> {
        let id = Self::case_id_by_ref(env.clone(), case_ref)?;
        certificate_of(&load_case(&env, id)?)
    }
}

#[cfg(test)]
mod test;
