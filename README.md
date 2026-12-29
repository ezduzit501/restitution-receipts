# Restitution Receipts

Pay the court. Keep the proof.

Pay court fines and restitution in small amounts. The contract forwards value to the victim or court account and records a permanent proof-of-payment total to use when applying to seal your record. Ties straight to SealReady.

## Contract
- Network: Stellar testnet
- Contract ID: `CBVOOKWLK4OYJCR2ZZ6WWDACNDDXMEFURSASISS2QVJKVYIOCG5LEEZS`
- Explorer: https://stellar.expert/explorer/testnet/contract/CBVOOKWLK4OYJCR2ZZ6WWDACNDDXMEFURSASISS2QVJKVYIOCG5LEEZS
- Functions: deposit(from, amount, receipt_hash), release(amount), refund(amount), held(), paid(), receipts()

## Front end
One page in `public/index.html`. Open it, contract ID is shown, demo flow is deposit, receipt, release.

## Video
60-second demo script in `VIDEO.md`.

## Honest scope
Testnet proof of concept built during Stellar Hacks: Full Orbit by James Hensley, Reclaimed Ventures. No real money, no facility, court, agency, or mainnet integration claimed.
