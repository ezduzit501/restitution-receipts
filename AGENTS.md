# AGENTS.md: Restitution Receipts

For judges and coding agents checking this Stellar Hacks: Full Orbit entry.

## Commands

```bash
cargo test                                               # 29 contract tests
npm test                                                 # 12 simulation tests (node --test)
npm start                                                # web page at http://localhost:4173
npm ci --prefix scripts && node scripts/deploy-and-seed.mjs   # deploy your own copy to testnet
```

Checks CI also runs:

```bash
cargo fmt --all -- --check
cargo clippy --all-targets -- -D warnings
sha256sum -c artifacts/SHA256SUMS
node --check web/app.js && node --check web/sim.js && node --check scripts/deploy-and-seed.mjs
```

Build the wasm (soroban-sdk 30 needs the Stellar CLI v30+):

```bash
stellar contract build --package restitution-ledger
```

Environment variables: none required. Never add secrets, seed phrases or private keys.

## Proof status

- `restitution-ledger` contract ID: `CBKL6KJZOJ26QTTSD34UXDVTSI5RWKRXCJTBL6DCDF75ZII7BTV2PGO4` (https://stellar.expert/explorer/testnet/contract/CBKL6KJZOJ26QTTSD34UXDVTSI5RWKRXCJTBL6DCDF75ZII7BTV2PGO4). Deploy transaction: `27c0534e48cb659ee2e538bc6d23f54f5b1912141f3ead0ec88f737fbaa46782`. All 16 transactions are in `deployments/testnet.json`.
- Earlier v1 proof, made by the earlier v1 code (a generic escrow): `proofs/v1-2026-12-29.json`, contract `CBVOOKWLK4OYJCR2ZZ6WWDACNDDXMEFURSASISS2QVJKVYIOCG5LEEZS`.

## Limits

Testnet only. Fictional demo data. Read-only page, no wallet. Not used by any court. Not an official court site. Not legal advice.
