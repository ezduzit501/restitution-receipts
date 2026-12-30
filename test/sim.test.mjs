// Tests for web/sim.js, the JavaScript mirror of the contract rules.
// Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as sim from "../web/sim.js";

const sha = (t) => createHash("sha256").update(t).digest("hex");
const ADMIN = "admin";
const CLERK = "clerk";

function fresh() {
  const s = sim.createLedger({ admin: ADMIN });
  sim.registerClerk(s, ADMIN, CLERK, "Office (fictional)", 0);
  return s;
}

function open(s, total, bps = 6000, extra = {}) {
  return sim.openCase(
    s,
    CLERK,
    { clerk: CLERK, caseRef: sha(String(Math.random())), payer: "payer", victim: "victim", court: "court", totalOwed: total, victimBps: bps, ...extra },
    100,
  );
}

const err = (name) => (e) => e instanceof sim.SimError && e.code === name;

test("full story ends PaidInFull with a certificate", () => {
  const s = fresh();
  const id = open(s, 1000n, 7500);
  const r1 = sim.pay(s, "payer", { caseId: id, from: "payer", amount: 400n }, 200);
  assert.equal(r1.victimAmount, 300n);
  assert.equal(r1.courtAmount, 100n);
  const r2 = sim.pay(s, "family", { caseId: id, from: "family", amount: 600n }, 300);
  assert.equal(r2.payerOfRecord, "payer");
  assert.equal(r2.remainingAfter, 0n);
  const c = sim.getCase(s, id);
  assert.equal(c.status, "PaidInFull");
  assert.equal(c.paidInFullAt, 300);
  assert.equal(s.events.at(-1).type, "paid_full");
  const cert = sim.certificate(s, id);
  assert.equal(cert.receiptCount, 2);
  assert.deepEqual(sim.certificateByRef(s, c.caseRef), cert);
  assert.equal(sim.balanceOf(s, "victim"), 750n);
  assert.equal(sim.balanceOf(s, "court"), 250n);
  assert.throws(() => sim.pay(s, "payer", { caseId: id, from: "payer", amount: 1n }, 400), err("CaseClosed"));
});

test("cumulative split matches the contract test vector", () => {
  const s = fresh();
  const total = 10_007n;
  const id = open(s, total, 3333);
  let sum = 0n;
  for (const a of [1n, 2n, 7n, 13n, 999n, 1n, 3n, 4000n, 17n, 2500n, 1111n]) {
    const r = sim.pay(s, "payer", { caseId: id, from: "payer", amount: a }, 1);
    assert.equal(r.victimAmount + r.courtAmount, a);
    sum += a;
    assert.equal(sim.getCase(s, id).victimPaid, (sum * 3333n) / 10000n);
  }
  sim.pay(s, "payer", { caseId: id, from: "payer", amount: total - sum }, 2);
  const c = sim.getCase(s, id);
  assert.equal(c.victimPaid, (total * 3333n) / 10000n);
  assert.equal(c.victimPaid + c.courtPaid, total);
});

test("tiny payments alternate so rounding never drifts", () => {
  const s = fresh();
  const id = open(s, 3n, 5000);
  const splits = [1, 2, 3].map(() => {
    const r = sim.pay(s, "payer", { caseId: id, from: "payer", amount: 1n }, 1);
    return [r.victimAmount, r.courtAmount];
  });
  assert.deepEqual(splits, [[0n, 1n], [1n, 0n], [0n, 1n]]);
});

test("payment errors mirror the contract", () => {
  const s = fresh();
  const id = open(s, 100n);
  assert.throws(() => sim.pay(s, "payer", { caseId: id, from: "payer", amount: 0n }, 1), err("InvalidAmount"));
  assert.throws(() => sim.pay(s, "payer", { caseId: id, from: "payer", amount: 101n }, 1), err("Overpayment"));
  assert.throws(() => sim.pay(s, "payer", { caseId: 9, from: "payer", amount: 1n }, 1), err("CaseNotFound"));
  assert.throws(() => sim.pay(s, "thief", { caseId: id, from: "payer", amount: 1n }, 1), err("Unauthorized"));
  assert.equal(sim.getCase(s, id).receiptCount, 0);
});

test("open_case validation", () => {
  const s = fresh();
  assert.throws(() => open(s, 0n), err("InvalidAmount"));
  assert.throws(() => open(s, 10n, 10001), err("InvalidShare"));
  assert.throws(() => open(s, 10n, 5000, { payer: "victim" }), err("InvalidParties"));
  assert.throws(() => open(s, 10n, 5000, { dueDate: 100 }), err("InvalidDueDate"));
  open(s, 10n, 5000, { caseRef: "dup" });
  assert.throws(() => open(s, 10n, 5000, { caseRef: "dup" }), err("DuplicateCase"));
});

test("amend and waive", () => {
  const s = fresh();
  const id = open(s, 1000n);
  sim.pay(s, "payer", { caseId: id, from: "payer", amount: 300n }, 1);
  assert.throws(() => sim.amendTotal(s, CLERK, id, 299n, "r", 2), err("BelowPaid"));
  assert.throws(() => sim.amendTotal(s, CLERK, id, 1000n, "r", 2), err("InvalidAmount"));
  assert.throws(() => sim.amendTotal(s, "other", id, 900n, "r", 2), err("Unauthorized"));
  sim.amendTotal(s, CLERK, id, 300n, "r", 3);
  assert.equal(sim.getCase(s, id).status, "PaidInFull");

  const id2 = open(s, 500n);
  sim.pay(s, "payer", { caseId: id2, from: "payer", amount: 50n }, 1);
  assert.equal(sim.waiveRemainder(s, CLERK, id2, "r", 9), 450n);
  const cert = sim.certificate(s, id2);
  assert.equal(cert.status, "Waived");
  assert.equal(cert.waivedAt, 9);
  assert.throws(() => sim.waiveRemainder(s, CLERK, id2, "r", 9), err("CaseClosed"));
});

test("deactivated clerk is locked out, payments still work", () => {
  const s = fresh();
  const id = open(s, 100n);
  sim.deactivateClerk(s, ADMIN, CLERK);
  assert.throws(() => open(s, 10n), err("ClerkInactive"));
  assert.throws(() => sim.waiveRemainder(s, CLERK, id, "r", 2), err("ClerkInactive"));
  sim.pay(s, "payer", { caseId: id, from: "payer", amount: 10n }, 2);
  assert.throws(() => sim.registerClerk(s, "nobody", "x", "x", 1), err("Unauthorized"));
});

test("certificate needs a settled case", () => {
  const s = fresh();
  const id = open(s, 100n);
  assert.throws(() => sim.certificate(s, id), err("NotSettled"));
  assert.throws(() => sim.certificateByRef(s, "missing"), err("CaseNotFound"));
});

test("receipts paginate per case", () => {
  const s = fresh();
  const id = open(s, 10_000n);
  for (let i = 1; i <= 5; i++) sim.pay(s, "payer", { caseId: id, from: "payer", amount: BigInt(i) }, i);
  assert.equal(sim.receipts(s, id, 1, 2).length, 2);
  assert.equal(sim.receipts(s, id, 5, 2)[0].index, 5);
  assert.equal(sim.receipts(s, id, 0, 1000).length, 5);
  assert.equal(sim.receipts(s, id, 6, 2).length, 0);
});

test("XLM formatting and parsing", () => {
  assert.equal(sim.formatXlm(10_000_000n), "1");
  assert.equal(sim.formatXlm(12_345_000_000n), "1,234.5");
  assert.equal(sim.formatXlm(1n), "0.0000001");
  assert.equal(sim.parseXlm("12.5"), 125_000_000n);
  assert.equal(sim.parseXlm("0.0000001"), 1n);
  assert.equal(sim.parseXlm("-1"), null);
  assert.equal(sim.parseXlm("1.12345678"), null);
  assert.equal(sim.parseXlm("abc"), null);
});

test("fictional demo story reaches every state", async () => {
  const s = await sim.buildDemo(sha, 2_000_000_000);
  const statuses = s.cases.map((c) => c.status);
  assert.deepEqual(statuses, ["PaidInFull", "Open", "Waived"]);
  assert.equal(sim.getCase(s, 2).amendments, 1);
  assert.equal(sim.remaining(sim.getCase(s, 2)), 230n * sim.STROOPS);
  assert.equal(s.clerks.get(sim.DEMO.clerk2).active, false);
  const ref = sha(`${sim.DEMO.dockets.A}|${sim.DEMO_SALT}`);
  assert.equal(sim.certificateByRef(s, ref).status, "PaidInFull");
  for (const c of s.cases) assert.equal(c.victimPaid + c.courtPaid, c.paid);
});

test("payment fails without enough funds and changes nothing", () => {
  const s = fresh();
  const id = open(s, 1000n);
  s.balances.set("payer", 10n);
  assert.throws(() => sim.pay(s, "payer", { caseId: id, from: "payer", amount: 50n }, 1), err("InsufficientBalance"));
  assert.equal(sim.getCase(s, id).paid, 0n);
  assert.equal(sim.balanceOf(s, "payer"), 10n);
});
