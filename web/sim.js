// Pure JavaScript mirror of the restitution-ledger contract rules.
// Used by the page in simulation mode and tested by test/sim.test.mjs.
// Amounts are BigInt in stroops (1 XLM = 10,000,000 stroops), like the contract.
// No network, no wallet, no money. Every name and case here is fictional.

export const BPS_DENOM = 10_000n;
export const MAX_PAGE = 25;
export const STROOPS = 10_000_000n;

/** Contract error codes, same numbers as `Error` in contracts/restitution-ledger/src/lib.rs. */
export const ERRORS = {
  CaseNotFound: [1, "No case with that id or reference."],
  ClerkNotFound: [2, "That address is not a registered clerk office."],
  ClerkInactive: [3, "That clerk office was deactivated by the admin."],
  ClerkExists: [4, "That clerk office is already registered and active."],
  InvalidAmount: [5, "Amount must be greater than zero (and differ from the old total)."],
  InvalidShare: [6, "Victim share must be 0 to 10000 basis points."],
  InvalidDueDate: [7, "Due date must be in the future."],
  CaseClosed: [8, "This case is settled. No more changes."],
  Overpayment: [9, "That is more than the remaining balance."],
  BelowPaid: [10, "The new total cannot be below what was already paid."],
  NotSettled: [11, "The case still has a balance, so there is no certificate yet."],
  DuplicateCase: [12, "A case with this reference already exists."],
  ReceiptNotFound: [13, "No receipt with that id."],
  InvalidParties: [14, "The payer cannot also be the victim or the court."],
  Overflow: [15, "Number too large."],
};

export const ERROR_BY_CODE = Object.fromEntries(
  Object.entries(ERRORS).map(([name, [code, msg]]) => [code, { name, msg }]),
);

export class SimError extends Error {
  constructor(name) {
    const entry = ERRORS[name];
    const msg = entry
      ? `${entry[1]} (${name})`
      : name === "Unauthorized"
        ? "The required account did not sign this call (auth)."
        : name === "InsufficientBalance"
          ? "The paying account does not have enough XLM. The token transfer fails and the whole payment is undone."
          : name;
    super(msg);
    this.code = name;
    this.number = entry ? entry[0] : 0;
  }
}

const fail = (name) => {
  throw new SimError(name);
};

/** Signature check stand-in: the simulated caller must be the required signer. */
function requireAuth(caller, who) {
  if (caller !== who) throw new SimError("Unauthorized");
}

const big = (v) => (typeof v === "bigint" ? v : BigInt(v));

/** floor(paid * bps / 10000). BigInt division truncates toward zero, and paid >= 0. */
export function victimShare(paid, bps) {
  return (big(paid) * big(bps)) / BPS_DENOM;
}

/**
 * How one payment splits, using the cumulative rule: after the payment the
 * victim has floor(paidAfter * bps / 10000) in total.
 */
export function splitPayment(c, amount) {
  const paidAfter = c.paid + big(amount);
  const victimAfter = victimShare(paidAfter, c.victimBps);
  const victimAmount = victimAfter - c.victimPaid;
  return { victimAmount, courtAmount: big(amount) - victimAmount, paidAfter, victimAfter };
}

export function createLedger({ admin, token = "native-xlm" }) {
  return {
    admin,
    token,
    clerks: new Map(),
    cases: [],
    receipts: [],
    refs: new Map(),
    events: [],
    balances: new Map(),
  };
}

function emit(s, type, data) {
  s.events.push({ type, ...data });
}

function credit(s, addr, amount) {
  s.balances.set(addr, (s.balances.get(addr) ?? 0n) + amount);
}

export function balanceOf(s, addr) {
  return s.balances.get(addr) ?? 0n;
}

export function getCase(s, id) {
  const c = s.cases[Number(id) - 1];
  if (!c) fail("CaseNotFound");
  return c;
}

export function remaining(c) {
  return c.totalOwed - c.paid;
}

function activeClerk(s, caller, clerk) {
  requireAuth(caller, clerk);
  const c = s.clerks.get(clerk);
  if (!c) fail("ClerkNotFound");
  if (!c.active) fail("ClerkInactive");
  return c;
}

export function setAdmin(s, caller, newAdmin) {
  requireAuth(caller, s.admin);
  emit(s, "admin_set", { oldAdmin: s.admin, newAdmin });
  s.admin = newAdmin;
}

export function registerClerk(s, caller, clerk, name, now) {
  requireAuth(caller, s.admin);
  const existing = s.clerks.get(clerk);
  if (existing && existing.active) fail("ClerkExists");
  if (existing) {
    existing.active = true;
    existing.name = name;
  } else {
    s.clerks.set(clerk, { address: clerk, name, active: true, registeredAt: now, casesOpened: 0 });
  }
  emit(s, "clerk_on", { clerk, name });
}

export function deactivateClerk(s, caller, clerk) {
  requireAuth(caller, s.admin);
  const c = s.clerks.get(clerk);
  if (!c) fail("ClerkNotFound");
  if (!c.active) fail("ClerkInactive");
  c.active = false;
  emit(s, "clerk_off", { clerk });
}

export function openCase(s, caller, args, now) {
  const { clerk, caseRef, payer, victim, court, dueDate = null } = args;
  const totalOwed = big(args.totalOwed);
  const victimBps = Number(args.victimBps);
  const clerkRec = activeClerk(s, caller, clerk);
  if (totalOwed <= 0n) fail("InvalidAmount");
  if (!Number.isInteger(victimBps) || victimBps < 0 || victimBps > 10_000) fail("InvalidShare");
  if (payer === victim || payer === court) fail("InvalidParties");
  if (dueDate !== null && dueDate <= now) fail("InvalidDueDate");
  if (s.refs.has(caseRef)) fail("DuplicateCase");
  const id = s.cases.length + 1;
  const c = {
    id,
    caseRef,
    clerk,
    payer,
    victim,
    court,
    totalOwed,
    paid: 0n,
    victimPaid: 0n,
    courtPaid: 0n,
    victimBps,
    dueDate,
    openedAt: now,
    status: "Open",
    receiptCount: 0,
    paidInFullAt: 0,
    waivedAt: 0,
    waivedAmount: 0n,
    amendments: 0,
    receiptIds: [],
  };
  s.cases.push(c);
  s.refs.set(caseRef, id);
  clerkRec.casesOpened += 1;
  emit(s, "opened", { caseId: id, caseRef, clerk, payer, victim, court, totalOwed, victimBps });
  return id;
}

function markPaidInFull(s, c, now) {
  c.status = "PaidInFull";
  c.paidInFullAt = now;
  emit(s, "paid_full", {
    caseId: c.id,
    caseRef: c.caseRef,
    totalOwed: c.totalOwed,
    receiptCount: c.receiptCount,
    paidInFullAt: now,
  });
}

export function pay(s, caller, { caseId, from, amount, memoHash = "0".repeat(64) }, now, ledger = 0) {
  requireAuth(caller, from);
  const amt = big(amount);
  if (amt <= 0n) fail("InvalidAmount");
  const c = getCase(s, caseId);
  if (c.status !== "Open") fail("CaseClosed");
  if (amt > remaining(c)) fail("Overpayment");
  const { victimAmount, courtAmount, paidAfter, victimAfter } = splitPayment(c, amt);
  // Token-level check, done by the token contract on chain. Only applies to
  // accounts the simulation tracks a balance for.
  if (s.balances.has(from) && s.balances.get(from) < amt) fail("InsufficientBalance");

  // Same order as the contract: money moves first, from `from` straight to
  // the victim and the court. Nothing is held.
  if (s.balances.has(from)) credit(s, from, -amt);
  if (victimAmount > 0n) credit(s, c.victim, victimAmount);
  if (courtAmount > 0n) credit(s, c.court, courtAmount);

  c.paid = paidAfter;
  c.victimPaid = victimAfter;
  c.courtPaid += courtAmount;
  c.receiptCount += 1;
  const receipt = {
    id: s.receipts.length + 1,
    caseId: c.id,
    index: c.receiptCount,
    payerOfRecord: c.payer,
    from,
    amount: amt,
    victimAmount,
    courtAmount,
    remainingAfter: remaining(c),
    paidAt: now,
    ledger,
    memoHash,
  };
  s.receipts.push(receipt);
  c.receiptIds.push(receipt.id);
  emit(s, "payment", {
    caseId: c.id,
    from,
    receiptId: receipt.id,
    amount: amt,
    victimAmount,
    courtAmount,
    remainingAfter: receipt.remainingAfter,
  });
  if (receipt.remainingAfter === 0n) markPaidInFull(s, c, now);
  return receipt;
}

export function amendTotal(s, caller, caseId, newTotal, reasonHash, now) {
  const c = getCase(s, caseId);
  activeClerk(s, caller, c.clerk);
  if (c.status !== "Open") fail("CaseClosed");
  const nt = big(newTotal);
  if (nt <= 0n || nt === c.totalOwed) fail("InvalidAmount");
  if (nt < c.paid) fail("BelowPaid");
  const oldTotal = c.totalOwed;
  c.totalOwed = nt;
  c.amendments += 1;
  emit(s, "amended", { caseId: c.id, oldTotal, newTotal: nt, reasonHash });
  if (remaining(c) === 0n) markPaidInFull(s, c, now);
}

export function waiveRemainder(s, caller, caseId, reasonHash, now) {
  const c = getCase(s, caseId);
  activeClerk(s, caller, c.clerk);
  if (c.status !== "Open") fail("CaseClosed");
  const waived = remaining(c);
  c.status = "Waived";
  c.waivedAmount = waived;
  c.waivedAt = now;
  emit(s, "waived", { caseId: c.id, waivedAmount: waived, paid: c.paid, reasonHash });
  return waived;
}

export function reassignCase(s, caller, caseId, newClerk) {
  requireAuth(caller, s.admin);
  const c = getCase(s, caseId);
  if (c.status !== "Open") fail("CaseClosed");
  const rec = s.clerks.get(newClerk);
  if (!rec) fail("ClerkNotFound");
  if (!rec.active) fail("ClerkInactive");
  emit(s, "reassign", { caseId: c.id, oldClerk: c.clerk, newClerk });
  c.clerk = newClerk;
}

export function receipts(s, caseId, start = 1, limit = MAX_PAGE) {
  const c = getCase(s, caseId);
  const from = Math.max(1, start);
  const n = Math.min(limit, MAX_PAGE);
  return c.receiptIds.slice(from - 1, from - 1 + n).map((rid) => s.receipts[rid - 1]);
}

export function certificate(s, caseId) {
  const c = getCase(s, caseId);
  if (c.status === "Open") fail("NotSettled");
  return {
    caseId: c.id,
    caseRef: c.caseRef,
    status: c.status,
    clerk: c.clerk,
    totalOwed: c.totalOwed,
    paid: c.paid,
    victimPaid: c.victimPaid,
    courtPaid: c.courtPaid,
    waivedAmount: c.waivedAmount,
    receiptCount: c.receiptCount,
    paidInFullAt: c.paidInFullAt,
    waivedAt: c.waivedAt,
  };
}

export function certificateByRef(s, caseRef) {
  const id = s.refs.get(caseRef);
  if (!id) fail("CaseNotFound");
  return certificate(s, id);
}

// ---------------------------------------------------------------- formatting

/** Stroops (BigInt) to an XLM string with up to 7 decimals, trailing zeros trimmed. */
export function formatXlm(stroops) {
  const v = big(stroops);
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const whole = abs / STROOPS;
  const frac = (abs % STROOPS).toString().padStart(7, "0").replace(/0+$/, "");
  const wholeStr = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}${wholeStr}${frac ? "." + frac : ""}`;
}

/** "12.5" XLM to stroops. Returns null for anything that is not a plain positive decimal. */
export function parseXlm(input) {
  const t = String(input).trim();
  if (!/^\d+(\.\d{1,7})?$/.test(t)) return null;
  const [w, f = ""] = t.split(".");
  return BigInt(w) * STROOPS + BigInt(f.padEnd(7, "0"));
}

/** Percent paid, 0 to 100, one decimal. */
export function percentPaid(c) {
  if (c.totalOwed <= 0n) return 0;
  return Number((c.paid * 1000n) / c.totalOwed) / 10;
}

// ---------------------------------------------------------------- fictional demo

export const DEMO_SALT = "restitution-receipts-public-demo-salt";

/** The fictional story the deploy script also seeds on testnet. */
export const DEMO = {
  admin: "ADMIN (fictional)",
  clerk: "Example County Circuit Clerk (fictional)",
  clerk2: "Example Municipal Court Clerk (fictional)",
  people: {
    payerA: "Payer A (fictional)",
    familyA: "Family member of Payer A (fictional)",
    payerB: "Payer B (fictional)",
    payerC: "Payer C (fictional)",
    victimA: "Victim A (fictional)",
    victimB: "Victim B (fictional)",
    victimC: "Victim C (fictional)",
    court: "Example County court fund (fictional)",
  },
  dockets: {
    A: "EXAMPLE-CO-CR-2024-0117",
    B: "EXAMPLE-CO-CR-2025-0342",
    C: "EXAMPLE-MUNI-2023-0089",
  },
};

/**
 * Builds the fictional demo ledger. `hashRef(text)` must return the hex
 * SHA-256 of `text` (async in the browser, sync in tests).
 */
export async function buildDemo(hashRef, now = Math.floor(Date.now() / 1000)) {
  const P = DEMO.people;
  const s = createLedger({ admin: DEMO.admin });
  const xlm = (n) => BigInt(Math.round(n * 1e7));
  const fund = (who, n) => credit(s, who, xlm(n));
  for (const who of [P.payerA, P.familyA, P.payerB, P.payerC]) fund(who, 1000);

  const day = 86_400;
  const t0 = now - 200 * day;
  registerClerk(s, DEMO.admin, DEMO.clerk, DEMO.clerk, t0);
  registerClerk(s, DEMO.admin, DEMO.clerk2, DEMO.clerk2, t0);
  const ref = async (k) => hashRef(`${DEMO.dockets[k]}|${DEMO_SALT}`);

  // Case A: three installments, one paid by family. Ends PaidInFull.
  const a = openCase(
    s,
    DEMO.clerk,
    {
      clerk: DEMO.clerk,
      caseRef: await ref("A"),
      payer: P.payerA,
      victim: P.victimA,
      court: P.court,
      totalOwed: xlm(120),
      victimBps: 7_000,
    },
    t0,
  );
  pay(s, P.payerA, { caseId: a, from: P.payerA, amount: xlm(40) }, t0 + 30 * day);
  pay(s, P.familyA, { caseId: a, from: P.familyA, amount: xlm(50) }, t0 + 61 * day);
  pay(s, P.payerA, { caseId: a, from: P.payerA, amount: xlm(30) }, t0 + 92 * day);

  // Case B: open with a due date, two payments, total amended by the clerk.
  const b = openCase(
    s,
    DEMO.clerk,
    {
      clerk: DEMO.clerk,
      caseRef: await ref("B"),
      payer: P.payerB,
      victim: P.victimB,
      court: P.court,
      totalOwed: xlm(300),
      victimBps: 5_000,
      dueDate: now + 400 * day,
    },
    t0 + 10 * day,
  );
  pay(s, P.payerB, { caseId: b, from: P.payerB, amount: xlm(25) }, t0 + 40 * day);
  pay(s, P.payerB, { caseId: b, from: P.payerB, amount: xlm(25) }, t0 + 70 * day);
  amendTotal(s, DEMO.clerk, b, xlm(280), "a1".repeat(32), t0 + 80 * day);

  // Case C: one payment, then the remainder is waived.
  const c = openCase(
    s,
    DEMO.clerk2,
    {
      clerk: DEMO.clerk2,
      caseRef: await ref("C"),
      payer: P.payerC,
      victim: P.victimC,
      court: P.court,
      totalOwed: xlm(200),
      victimBps: 8_000,
    },
    t0 + 20 * day,
  );
  pay(s, P.payerC, { caseId: c, from: P.payerC, amount: xlm(20) }, t0 + 50 * day);
  waiveRemainder(s, DEMO.clerk2, c, "b2".repeat(32), t0 + 150 * day);

  // The second clerk office is then deactivated by the admin.
  deactivateClerk(s, DEMO.admin, DEMO.clerk2);

  return s;
}
