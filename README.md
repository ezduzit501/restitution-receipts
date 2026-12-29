# Restitution Receipts

<img src="media-generation-logo-pro-0-5fd73bd3-9566-421c-b3d4-87167b388250.webp" alt="Restitution Receipts logo" width="180">

**Pay the court. Keep the proof.**

Small restitution and court payments go into one Soroban escrow. Each deposit records a receipt hash. Release forwards value to the beneficiary account set at deployment, and the contract keeps running held, paid, and receipt totals.

Stellar testnet proof of concept, built during Stellar Hacks: Full Orbit by James Hensley, Reclaimed Ventures. No real money, and no court, agency, facility, or mainnet integration is claimed.

## Judge quickstart (60 seconds)

1. Open `public/index.html` in a browser, or serve the folder: `python3 -m http.server --directory public 8000` then visit `http://localhost:8000`.
2. Run the simulation: deposit, then release part and refund the rest. It is labeled simulation only, sends nothing, and connects no wallet. State rules mirror the contract code.
3. Click **Verify on Stellar Expert** on the page, or open the contract directly: https://stellar.expert/explorer/testnet/contract/CBVOOKWLK4OYJCR2ZZ6WWDACNDDXMEFURSASISS2QVJKVYIOCG5LEEZS
4. Cross check the hashes below against `contract.json` in this repo.
5. Read the whole contract. It is one file: `contracts/restitution-receipts/src/lib.rs`.

## Testnet proof

| Item | Value |
|---|---|
| Network | Stellar testnet |
| Contract ID | `CBVOOKWLK4OYJCR2ZZ6WWDACNDDXMEFURSASISS2QVJKVYIOCG5LEEZS` |
| Explorer | https://stellar.expert/explorer/testnet/contract/CBVOOKWLK4OYJCR2ZZ6WWDACNDDXMEFURSASISS2QVJKVYIOCG5LEEZS |
| Upload tx | [54f4b15d1d49...](https://stellar.expert/explorer/testnet/tx/54f4b15d1d49b426a5c4eb5fbdd62a0e7099ce0cdf240401c12e8091b52349a9) |
| Deploy tx | [bb1b7478adee...](https://stellar.expert/explorer/testnet/tx/bb1b7478adee16b656efb4e76c069d290b74bbccc9204c63634b97633f5fa417) |
| Deposit tx | [2202f28b2578...](https://stellar.expert/explorer/testnet/tx/2202f28b25783db0819322b05f8c1800a7ad9465693856d08335f2c261fd6666) |
| Release tx | [34a2a93f035c...](https://stellar.expert/explorer/testnet/tx/34a2a93f035c558930fd2055f96687b99547dbef1bbc33a0c01060828dd3ea60) |
| Receipts in `contract.json` | 1 |

No refund transaction is listed in `contract.json`. Refund exists in the contract code and in the front end simulation. It is not claimed as executed on testnet.

## How it works

```mermaid
flowchart LR
    A["Payer"] -->|"deposit(from, amount, receipt_hash)<br/>sender authorizes"| C["Restitution Receipts contract<br/>held / paid / receipts"]
    C -->|"release(amount)<br/>admin authorizes"| B["Victim or court account"]
    C -->|"refund(amount)<br/>admin authorizes"| A
    C -->|"held() paid() receipts()<br/>anyone reads"| P["Public proof"]
```

Constructor: `__constructor(admin, token, beneficiary)`. The token and beneficiary are fixed at deployment.

| Function | Who authorizes | Effect |
|---|---|---|
| `deposit(from, amount, receipt_hash)` | Sender | Pulls `amount` into the contract. `held` rises, `receipts` rises by 1, last sender and last receipt hash stored. Returns receipt count. |
| `release(amount)` | Admin | Sends `amount` to the beneficiary. `held` falls, `paid` rises. Asserts `0 < amount <= held`. |
| `refund(amount)` | Admin | Sends `amount` to the last sender. `held` falls. `paid` and `receipts` unchanged. |
| `held()` / `paid()` / `receipts()` | Anyone | Read only totals. |

Storage keys (instance storage): `admin`, `token`, `benef`, `held`, `paid`, `count`, `last`, `sender`.

## Why

Paying a balance down is hard enough. Proving every small payment later, when a record sealing application asks what was paid, should not depend on a shoebox of paper receipts. This contract makes the payment total readable from one contract ID.

## Front end

One static page, no build step, no external assets beyond `media-generation-logo-pro-0-5fd73bd3-9566-421c-b3d4-87167b388250.webp`: `public/index.html`.

- Dark, oversized type, one signal color.
- Interactive deposit, release, and refund simulation, clearly labeled as simulation, with held, paid, refunded, and receipts state. Refunded is page only, because the contract has no refunded getter.
- Contract ID with copy button, explorer link, and upload, deploy, deposit, and release transaction links from `contract.json`.
- Honest scope section on the page itself, so the limits travel with the demo.

## Build and test

```sh
stellar contract build
cargo test
```

Honest note on tests: there is no `test.rs` test suite in this repo, so `cargo test` proves compilation, not behavior. Behavior proof for this submission is the testnet deposit and release transactions above.

## Video

60 second demo file: `demo-60s.mp4`. Script and shot list: `VIDEO.md`. No YouTube or Vimeo link is claimed in this README. Video is optional for this hackathon.

## Repo layout

```text
contracts/restitution-receipts/src/lib.rs   the contract
contract.json                   contract ID and testnet transaction hashes
public/index.html               one page demo and simulation
media-generation-logo-pro-0-5fd73bd3-9566-421c-b3d4-87167b388250.webp                logo
demo-60s.mp4                    60 second demo video
VIDEO.md                        video script
```

## Honest scope and known limits

- No court, victim, agency, or mainnet integration is claimed. The beneficiary is one address set in the constructor.
- The contract does not know a case number, a balance owed, or whether a court will accept this proof. That decision stays off chain.
- Only the last sender and last receipt hash are stored. There is no per payer or per case ledger in this version.
- Release and refund require the admin address. The admin is trusted in this proof of concept.

## Next steps, not yet built

- Per payer and per case accounting, instead of one last sender.
- Events on deposit, release, and refund, so indexers do not need to poll totals.
- A real test suite in `test.rs` covering authorization, over release, and refund paths.
- Wallet connected front end against testnet, replacing the simulation.

## Repo

`ezduzit501/restitution-receipts`

## Organizer checklist

- Public repo with full source: this repo. Contract source is in `contracts/restitution-receipts/src/lib.rs`, front end source is `public/index.html`, and proof data is in `contract.json`.
- Who it is for: people paying court or restitution balances in small amounts, victims or court accounts receiving release, and anyone who later needs public proof of totals paid.
- How it works: see "How it works" above.
- Stellar proof: contract `CBVOOKWLK4OYJCR2ZZ6WWDACNDDXMEFURSASISS2QVJKVYIOCG5LEEZS` on Stellar testnet. Upload, deploy, deposit, and release transaction hashes are in the table above and in `contract.json`.
- Live link: no public live demo link is claimed for this repo. Run the one-page front end locally with the command below. The front end is a labeled simulation, it sends nothing and connects no wallet.
- Video: `demo-60s.mp4` is in this repo and `VIDEO.md` is the script. No YouTube or Vimeo link is claimed in this README. Video is optional for this hackathon.
- Unfinished or mocked: testnet only, no real money, front end simulation is mocked, refund is in contract code and simulation but no refund transaction is claimed, admin is trusted, and no court, agency, facility, newsroom, or mainnet integration is claimed. See "Honest scope and known limits" above.

## How to run

Environment variables: none required. No secrets are needed to read the code, run the front end, or verify the testnet proof.

```bash
# Front end demo, from the repo root
python3 -m http.server --directory public 8000
# open http://localhost:8000

# Contract build and compile check
stellar contract build
cargo test
```
