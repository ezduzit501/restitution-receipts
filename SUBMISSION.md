# DoraHacks submission text: Restitution Receipts

Paste-ready text for the Stellar Hacks: Full Orbit build page.

## Name

Restitution Receipts: Pay the court. Keep the proof.

## One-line pitch

Court fines and restitution paid in installments, split on Stellar straight to the victim and the court in one call, with a receipt for every payment and a paid-in-full certificate anyone can check by contract ID.

## Who it is for

People paying restitution and court costs over time, family members who pay for them, victims who are owed, clerk offices that manage the cases, and anyone who has to verify "paid in full" later, such as a record-sealing reviewer or an employer.

## The problem

Court payment plans can run for years. Proof of payment ends up spread across money order stubs, kiosk printouts and clerk ledgers. Many states expect a sentence to be complete before a record can be sealed, and that often includes restitution and court costs, so the person has to prove every payment. Victims often wait on a separate disbursement step. Rules differ by state. Not legal advice.

SealReady (https://sealready.online) helps people check record-sealing eligibility. Paying restitution is often a condition.

## How it works

1. An admin registers clerk offices. A clerk opens a case with a hash of the docket reference plus a salt (never the docket number), the payer, the victim, the court, the total owed, the victim share in basis points, and an optional due date.
2. The payer, or family paying for them, calls `pay`. The contract holds no money. In the same call it sends the victim share to the victim and the rest to the court with the native XLM Stellar Asset Contract. Overpayment is rejected.
3. Rounding is cumulative: after every payment the victim has exactly floor(total paid x share) and the court the rest, so many small payments never drift.
4. Every payment writes a numbered receipt (payer of record, who paid, amount, victim and court amounts, balance after, ledger time, memo hash), paginated per case.
5. At zero balance the case becomes PaidInFull, a `paid_full` event fires, and `certificate(case_id)` or `certificate_by_ref(hash)` returns the proof.
6. A clerk can amend the total with a reason hash (never below what was paid) or waive the remainder. The admin can deactivate a clerk and reassign its open cases. Payments never depend on a clerk being active.

## Stellar tech used

Soroban smart contract in Rust (soroban-sdk 30.1.0) with a constructor, SEP-41 token transfers through the native XLM Stellar Asset Contract, `require_auth` on every state change, typed `#[contractevent]` events and `#[contracterror]` errors, persistent storage with TTL extension, and Stellar RPC through `@stellar/stellar-sdk` 16.4 for reads and the deploy script.

## What judges can run

```bash
cargo test                       # 29 contract tests, including a run against the committed wasm
npm test                         # 12 tests for the simulation logic the page uses
npm start                        # static dashboard at http://localhost:4173
npm ci --prefix scripts && node scripts/deploy-and-seed.mjs   # deploy and seed your own testnet copy
```

No environment variables are needed.

## Testnet proof

`restitution-ledger` contract ID: `CBKL6KJZOJ26QTTSD34UXDVTSI5RWKRXCJTBL6DCDF75ZII7BTV2PGO4` (https://stellar.expert/explorer/testnet/contract/CBKL6KJZOJ26QTTSD34UXDVTSI5RWKRXCJTBL6DCDF75ZII7BTV2PGO4). Deploy transaction: `27c0534e48cb659ee2e538bc6d23f54f5b1912141f3ead0ec88f737fbaa46782`. All 16 transactions are in `deployments/testnet.json`.

Earlier v1 proof (made by the earlier v1 code, a generic deposit and release escrow, not this contract): contract CBVOOKWLK4OYJCR2ZZ6WWDACNDDXMEFURSASISS2QVJKVYIOCG5LEEZS, listed with its transactions in `proofs/v1-2026-12-29.json`.

## Honest scope

Real: the contract, 29 unit tests, the committed release wasm and its hash, the deploy script, the web dashboard, the testnet deployment of restitution-ledger, and the v1 testnet proof. Simulated: every case and person in the seeded demo is fictional; without a network the page falls back to a JavaScript mirror of the contract rules, labeled as simulation. Unfinished: a USD stablecoin and anchor integration for real court payments, and any court partner. The page is read only and connects no wallet. Not an official court site. Not legal advice. All demo data is fictional.

## Builder

James Hensley, founder of Reclaimed Ventures LLC (SealReady and On Paper), Conway, Arkansas.
