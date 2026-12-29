# AGENTS.md: Restitution Receipts

For judges and coding agents verifying this Stellar Hacks: Full Orbit submission.

## How to run

```bash
python3 -m http.server --directory public 8000
# open http://localhost:8000
```

Contract compile check:

```bash
stellar contract build
cargo test
```

Environment variables: none required. Do not add secrets, seed phrases, or private keys to this repo or to any command you run from it. Testnet only, no real money.

## Stellar proof

Stellar testnet contract `CBVOOKWLK4OYJCR2ZZ6WWDACNDDXMEFURSASISS2QVJKVYIOCG5LEEZS`. Upload, deploy, deposit, and release transaction hashes are in README.md and `contract.json`.

## Honest limits

Testnet proof of concept. Front end is a labeled simulation, sends nothing, connects no wallet. No refund transaction is claimed. Admin is trusted. No court, agency, facility, newsroom, or mainnet integration is claimed. There is no test.rs behavior suite in this repo.

## Video

Demo videos are optional for this hackathon. No YouTube or Vimeo link is claimed in this repo unless the README lists one. Any `demo-60s.mp4` file in the repo root is a local demo file, not a hosted video link.
