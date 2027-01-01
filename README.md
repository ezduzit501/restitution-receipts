# Restitution Receipts

<img src="web/logo.webp" alt="Restitution Receipts logo" width="140">

**Pay the court. Keep the proof.**

A Soroban contract (`restitution-ledger`) for court fines and restitution paid in small installments. Each payment splits on chain, straight to the victim and the court, in the same call. Every payment gets a numbered receipt. When the balance reaches zero, the case turns into a paid-in-full certificate that anyone can check by contract ID.

Not an official court site. Not legal advice. All demo data is fictional. Testnet only.

## Judge quickstart (3 minutes)

1. **On-chain proof:** `restitution-ledger` is deployed on testnet as `CBKL6KJZOJ26QTTSD34UXDVTSI5RWKRXCJTBL6DCDF75ZII7BTV2PGO4`. See "Testnet proof" below. The labeled v1 proof there was made by the earlier v1 escrow code, not by this contract.
2. **Tests, no keys:** `cargo test` runs 29 contract tests, including a run against the committed wasm. `npm test` runs 12 tests for the simulation logic the web page uses.
3. **Dashboard:** `npm start`, then open http://localhost:4173. The page reads the deployed contract from `web/deployment.json` (read only, nothing signed). Without a network it falls back to labeled simulation mode.
4. **Deploy your own copy:** `npm ci --prefix scripts && node scripts/deploy-and-seed.mjs`, or use this repo's **Actions** tab, **Deploy to testnet**, **Run workflow**. The script writes the contract ID and every transaction hash to `deployments/testnet.json`.
5. **Proof today:** current contract `CBKL6KJZOJ26QTTSD34UXDVTSI5RWKRXCJTBL6DCDF75ZII7BTV2PGO4` deployed Dec 31, 2026, deploy tx `27c0534e48cb659ee2e538bc6d23f54f5b1912141f3ead0ec88f737fbaa46782`. Demo video: https://youtu.be/GNyMdyHVzYQ

## Who it is for

- **People paying restitution, fines and court costs** over months or years, who later need to prove every payment and the final "paid in full", for example in a record-sealing petition.
- **Family members** who pay on someone's behalf and want that payment credited to the right person.
- **Victims**, who receive their share the moment a payment is made, instead of waiting for a clerk to disburse it.
- **Clerk offices**, which open cases, amend totals after a court order, and waive balances, with a public audit trail.
- **Verifiers** (a sealing reviewer, an employer, a probation office) who need to confirm "paid in full" without calling the courthouse.

## The problem

Payment plans for court debt run for a long time. Proof of payment ends up scattered across money order stubs, kiosk printouts and clerk ledgers. When a person later applies to seal a record, many states expect the sentence to be complete first, which often includes restitution and court costs, so the person has to prove it. Victims often wait on a separate disbursement step before money reaches them. Rules differ by state. Check your own state's rules. Not legal advice.

Tie-in: [SealReady](https://sealready.online) helps people check record-sealing eligibility. Paying restitution is often a condition.

## How it works

```mermaid
flowchart LR
    ADM["Admin"] -->|"register_clerk"| CL["Clerk office"]
    CL -->|"open_case(case_ref hash, payer, victim, court, total, victim_bps, due_date)"| LED["restitution-ledger contract<br/>cases, receipts, certificates<br/>holds no funds"]
    P["Payer or family<br/>(signs)"] -->|"pay(case_id, from, amount, memo_hash)"| LED
    LED -->|"victim share, same call"| V["Victim"]
    LED -->|"court share, same call"| CT["Court"]
    LED -->|"balance hits 0: paid_full event"| CERT["certificate(case_id)<br/>certificate_by_ref(hash)"]
    CL -->|"amend_total / waive_remainder<br/>(reason hash)"| LED
    VER["Verifier"] -->|"reads by contract ID"| CERT
```

1. The admin registers clerk offices. A registered clerk opens a case with a SHA-256 hash of the docket reference plus a salt (never the docket number itself), the payer of record, the victim, the court, the total owed, the victim's share in basis points (the court gets the rest) and an optional due date.
2. Anyone can pay toward a case: the payer, or family paying for them. The account that sends the money signs. Payments over the remaining balance are rejected.
3. The contract does not hold funds. In the same call it transfers the victim share to the victim and the court share to the court using a SEP-41 token (the native XLM Stellar Asset Contract on testnet).
4. Rounding is cumulative. After every payment the victim has received exactly `floor(total_paid * victim_bps / 10000)` and the court has the rest. Each receipt's victim and court amounts add up to the payment exactly, and many small payments never drift by a stroop.
5. Each payment writes a receipt: id, case id, index within the case, payer of record, the account that paid, amount, victim amount, court amount, balance after, ledger timestamp, ledger sequence and a memo hash (for example a hash of a money order number).
6. When the balance reaches zero the case becomes `PaidInFull`, `paid_in_full_at` is set and a `paid_full` event fires. `certificate(case_id)` and `certificate_by_ref(case_ref)` return a compact proof.
7. The clerk can amend the total with a reason hash (never below what was already paid; amending to exactly what was paid closes the case), or waive the remainder (status `Waived`). The admin can deactivate a clerk office and move its open cases to another office. Payments never depend on a clerk being active.

## Contract API

Contract: `contracts/restitution-ledger/src/lib.rs`. Constructor: `__constructor(admin, token)`.

| Function | Who signs | Effect |
| --- | --- | --- |
| `set_admin(new_admin)` | admin | Hands over the admin role. Event `admin_set`. |
| `register_clerk(clerk, name)` | admin | Registers a clerk office, or reactivates a deactivated one. Event `clerk_on`. |
| `deactivate_clerk(clerk)` | admin | Clerk can no longer open, amend or waive. Event `clerk_off`. |
| `reassign_case(case_id, new_clerk)` | admin | Moves an open case to another active clerk office. Event `reassign`. |
| `open_case(clerk, case_ref, payer, victim, court, total_owed, victim_bps, due_date) -> u32` | clerk | Opens a case. Rejects duplicate `case_ref`, bad share, past due date, payer equal to victim or court. Event `opened`. |
| `pay(case_id, from, amount, memo_hash) -> Receipt` | `from` (payer or anyone paying for them) | Splits the payment straight to victim and court, writes a receipt. Rejects overpayment. Events `payment`, and `paid_full` when the balance hits zero. |
| `amend_total(case_id, new_total, reason_hash)` | the case's clerk | Changes the total. Never below what was paid. Event `amended` (and `paid_full` if it now equals what was paid). |
| `waive_remainder(case_id, reason_hash) -> i128` | the case's clerk | Waives the balance. Status `Waived`. Event `waived`. |
| `get_case`, `case_id_by_ref`, `remaining`, `case_count`, `list_cases(start, limit)` | anyone (read) | Case queries. Pages capped at 25. |
| `get_receipt(id)`, `receipt_count`, `receipts(case_id, start, limit)` | anyone (read) | Receipt queries, paginated per case. |
| `certificate(case_id)`, `certificate_by_ref(case_ref)` | anyone (read) | Proof for a settled case. `NotSettled` while a balance is open. |
| `get_clerk`, `admin`, `token` | anyone (read) | Config queries. |

Errors (`#[contracterror]`): `CaseNotFound=1, ClerkNotFound=2, ClerkInactive=3, ClerkExists=4, InvalidAmount=5, InvalidShare=6, InvalidDueDate=7, CaseClosed=8, Overpayment=9, BelowPaid=10, NotSettled=11, DuplicateCase=12, ReceiptNotFound=13, InvalidParties=14, Overflow=15`.

Storage: admin, token and counters in instance storage. Clerks, cases, receipts, the case index by reference and the per-case receipt index in persistent storage. Every read and write extends the entry's TTL. All money math is checked; overflow returns `Overflow` instead of panicking.

## Stellar technology used

- **Soroban smart contract** in Rust on **soroban-sdk 30.1.0**, with a **constructor** (`__constructor`) so admin and token are set at deploy time.
- **SEP-41 token interface** and the **native XLM Stellar Asset Contract** for payments. The contract calls `transfer` twice per payment (victim, court) and never custodies funds.
- **Soroban authorization** (`require_auth`) for every state change: admin, clerk, or the paying account.
- **`#[contractevent]`** typed events for every state change, and **`#[contracterror]`** typed errors.
- **Persistent and instance storage** with TTL extension.
- **Stellar RPC** (`simulateTransaction` for reads, `prepareTransaction` and `sendTransaction` in the deploy script) from `@stellar/stellar-sdk` 16.4.

## How to run

Environment variables: none required. No secrets are needed or used.

```bash
# Contract: 29 unit tests, including a run against the committed wasm
cargo test

# Simulation logic used by the web page: 12 tests
npm test

# Web page at http://localhost:4173 (static, no build step)
npm start

# Deploy your own copy to testnet and seed the fictional demo
npm ci --prefix scripts && node scripts/deploy-and-seed.mjs
```

**Deploy from GitHub, no local setup:** open this repo's **Actions** tab, pick **Deploy to testnet**, press **Run workflow**. It runs `scripts/deploy-and-seed.mjs` on GitHub's machines with fresh throwaway testnet accounts and commits `deployments/testnet.json` and `web/deployment.json` back to `main`.


The deploy script makes fresh throwaway testnet accounts, funds them with friendbot, uploads `artifacts/restitution_ledger.wasm`, deploys it, and seeds a fictional story that reaches every state:

| Fictional case | What happens | Ends in |
| --- | --- | --- |
| A, docket `EXAMPLE-CO-CR-2024-0117` | 120 XLM owed, 70% to victim. Payer pays 40, a family member pays 50 for them, payer pays the last 30. | `PaidInFull`, certificate |
| B, docket `EXAMPLE-CO-CR-2025-0342` | 300 XLM owed, 50% to victim, due date set. Two payments of 25. Clerk amends the total to 280. | `Open` |
| C, docket `EXAMPLE-MUNI-2023-0089` | 200 XLM owed, 80% to victim. One payment of 20. Clerk 2 waives the remaining 180. Admin then deactivates clerk 2. | `Waived`, certificate |

It writes `deployments/testnet.json` and `web/deployment.json` (contract ID, wasm hash, every transaction hash with its label and stellar.expert link, receipt id to transaction mapping, timestamp). It never writes or prints a secret key. A `workflow_dispatch` GitHub Action (`.github/workflows/deploy-testnet.yml`) runs the same script and commits those two files.

The web page reads `web/deployment.json`. If it is there, the page reads the live contract over Soroban RPC (read only, no wallet, nothing signed) and links every transaction to stellar.expert. If it is missing, the page says "Not deployed yet. Simulation mode with fictional data." and runs `web/sim.js`, which mirrors the contract rules and is covered by `test/sim.test.mjs`.

### Building the wasm

soroban-sdk 30 refuses to build a wasm outside the Stellar CLI (it checks for `stellar` v30+ at build time), so build with:

```bash
cargo install --locked stellar-cli@30.1.0 --no-default-features
stellar contract build --package restitution-ledger
sha256sum target/wasm32v1-none/release/restitution_ledger.wasm   # compare with artifacts/SHA256SUMS
```

The committed `artifacts/restitution_ledger.wasm` (30,460 bytes, SHA-256 `3b8c67e82c391e1737eb5d7a744bcc30f0948b0ec2ab9ee074af2bf3d51c0d51`, built with stellar-cli 30.1.0 and Rust 1.100.1) is what the deploy script uploads, and `cargo test` runs a full story against those exact bytes.

## Testnet proof

**`restitution-ledger` is deployed on Stellar testnet** (December 31, 2026, protocol 30, by this repo's Deploy to testnet GitHub Action).

- Contract ID: `CBKL6KJZOJ26QTTSD34UXDVTSI5RWKRXCJTBL6DCDF75ZII7BTV2PGO4` ([stellar.expert](https://stellar.expert/explorer/testnet/contract/CBKL6KJZOJ26QTTSD34UXDVTSI5RWKRXCJTBL6DCDF75ZII7BTV2PGO4))
- Deploy transaction: `27c0534e48cb659ee2e538bc6d23f54f5b1912141f3ead0ec88f737fbaa46782` ([stellar.expert](https://stellar.expert/explorer/testnet/tx/27c0534e48cb659ee2e538bc6d23f54f5b1912141f3ead0ec88f737fbaa46782))
- Wasm SHA-256 on chain: `3b8c67e82c391e1737eb5d7a744bcc30f0948b0ec2ab9ee074af2bf3d51c0d51`, the same as `artifacts/SHA256SUMS`.
- All 16 transactions (upload, deploy and demo seeding), each labeled with its explorer link: [`deployments/testnet.json`](deployments/testnet.json).

**Earlier v1 proof (not this contract).** On 2026-12-29 the earlier version of this repo, a generic 48-line deposit and release escrow, was deployed to testnet. That proof was made by the earlier v1 code, not by `restitution-ledger`. It is kept, labeled, in [`proofs/v1-2026-12-29.json`](proofs/v1-2026-12-29.json). The v1 source is in git history at commit `108bec2`, path `contracts/restitution-receipts/src/lib.rs`.

| v1 item | Value |
| --- | --- |
| v1 contract | [`CBVOOKWLK4OYJCR2ZZ6WWDACNDDXMEFURSASISS2QVJKVYIOCG5LEEZS`](https://stellar.expert/explorer/testnet/contract/CBVOOKWLK4OYJCR2ZZ6WWDACNDDXMEFURSASISS2QVJKVYIOCG5LEEZS) |
| v1 upload tx | [54f4b15d...](https://stellar.expert/explorer/testnet/tx/54f4b15d1d49b426a5c4eb5fbdd62a0e7099ce0cdf240401c12e8091b52349a9) |
| v1 deploy tx | [bb1b7478...](https://stellar.expert/explorer/testnet/tx/bb1b7478adee16b656efb4e76c069d290b74bbccc9204c63634b97633f5fa417) |
| v1 deposit tx | [2202f28b...](https://stellar.expert/explorer/testnet/tx/2202f28b25783db0819322b05f8c1800a7ad9465693856d08335f2c261fd6666) |
| v1 release tx | [34a2a93f...](https://stellar.expert/explorer/testnet/tx/34a2a93f035c558930fd2055f96687b99547dbef1bbc33a0c01060828dd3ea60) |

## Honest scope

What is real:
- The `restitution-ledger` contract, its 29 unit tests (auth, every error, rounding, paging, a full story, and a run against the committed wasm), and the committed release wasm with its SHA-256.
- The deploy and seed script was run against testnet: contract `CBKL6KJZOJ26QTTSD34UXDVTSI5RWKRXCJTBL6DCDF75ZII7BTV2PGO4` deployed Dec 31, 2026, deploy tx `27c0534e48cb659ee2e538bc6d23f54f5b1912141f3ead0ec88f737fbaa46782`.
- The v1 testnet proof above, made by the earlier v1 code.

What is simulated:
- Every case, docket and person in the seeded demo is fictional. If the network can't be reached, the web page falls back to `web/sim.js`, labeled as simulation. It moves no money.

What is unfinished or out of scope:
- No wallet in the page. It is read only on purpose. Payments are made with any Stellar wallet or the CLI.
- Not used by any court, clerk office or agency. No mainnet. No real money.
- The contract records payments in one token. Real court payments are in dollars, so a production version would use a regulated USD stablecoin on Stellar and an anchor for cash in and out. That integration is not built.
- A docket hash can be guessed if the docket format is known, so each case should use a salt that only the clerk and payer hold. The demo uses a public, fictional salt.
- The admin and clerk offices are trusted roles. The contract does not decide what anyone owes. Courts do.
- Not legal advice.

## Code map

```
contracts/restitution-ledger/src/lib.rs    Contract: types, errors, events, storage, API
contracts/restitution-ledger/src/test.rs   29 unit tests
artifacts/restitution_ledger.wasm          Release wasm the deploy script uploads
artifacts/SHA256SUMS                       sha256sum -c artifacts/SHA256SUMS
scripts/deploy-and-seed.mjs                Testnet deploy and fictional seed (writes deployments/testnet.json)
web/index.html, styles.css, app.js         Static read-only dashboard (live via RPC, or simulation)
web/sim.js                                 Contract rules in JavaScript for simulation mode
test/sim.test.mjs                          node --test suite for web/sim.js
proofs/v1-2026-12-29.json                  Earlier v1 testnet proof, labeled
.github/workflows/ci.yml                   fmt, clippy, tests, wasm hash, node checks
.github/workflows/deploy-testnet.yml       Manual testnet deploy that commits the record
```

## Builder

James Hensley, founder of Reclaimed Ventures LLC (SealReady and On Paper), Conway, Arkansas.

## License

MIT. See [LICENSE](LICENSE).
