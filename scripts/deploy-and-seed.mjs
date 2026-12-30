// Deploys the restitution-ledger contract to Stellar testnet and seeds a
// fictional story that reaches every state:
//   Case A: three installments (one paid by family), ends PaidInFull.
//   Case B: open with a due date, two installments, total amended by the clerk.
//   Case C: one installment, remainder waived by the clerk.
//   Clerk office 2 is deactivated at the end.
//
// Every account is a fresh throwaway testnet keypair funded by friendbot.
// No secret is written to disk or printed. The public record of what happened
// (contract ID, wasm hash, every transaction hash) goes to
// deployments/testnet.json and web/deployment.json.
//
// Usage: npm ci --prefix scripts && node scripts/deploy-and-seed.mjs   (Node 20+)

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RPC_URL = process.env.RPC_URL || "https://soroban-testnet.stellar.org";
const FRIENDBOT = process.env.FRIENDBOT_URL || "https://friendbot.stellar.org";
const PASSPHRASE = Networks.TESTNET;
const EXPLORER = "https://stellar.expert/explorer/testnet";
const WASM_FILE = "artifacts/restitution_ledger.wasm";
const MIN_PROTOCOL = 30; // soroban-sdk 30.1.0
const XLM = 10_000_000n; // stroops per XLM

// Same values as web/sim.js DEMO. Fictional dockets and a public demo salt.
const DEMO_SALT = "restitution-receipts-public-demo-salt";
const DOCKETS = {
  A: "EXAMPLE-CO-CR-2024-0117",
  B: "EXAMPLE-CO-CR-2025-0342",
  C: "EXAMPLE-MUNI-2023-0089",
};

const server = new rpc.Server(RPC_URL);
const log = (...a) => console.log(new Date().toISOString(), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const txs = [];
const receiptTx = {};

// ---------- helpers ----------

async function fund(label) {
  const kp = Keypair.random();
  for (let attempt = 1; attempt <= 5; attempt++) {
    const res = await fetch(`${FRIENDBOT}?addr=${kp.publicKey()}`);
    if (res.ok) {
      log(`funded ${label}: ${kp.publicKey()}`);
      return kp;
    }
    log(`friendbot ${res.status} for ${label}, retry ${attempt}`);
    await sleep(3000 * attempt);
  }
  throw new Error(`friendbot failed for ${label}`);
}

async function submit(signer, op, label) {
  const account = await server.getAccount(signer.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(op)
    .setTimeout(120)
    .build();
  const prepared = await server.prepareTransaction(tx);
  prepared.sign(signer);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") {
    throw new Error(`${label}: send failed ${JSON.stringify(sent.errorResult ?? sent)}`);
  }
  const hash = sent.hash;
  for (let i = 0; i < 60; i++) {
    const got = await server.getTransaction(hash);
    if (got.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      const value = got.returnValue ? scValToNative(got.returnValue) : null;
      txs.push({ label, hash, url: `${EXPLORER}/tx/${hash}`, ledger: got.ledger });
      log(`ok ${label} ${hash}`);
      return { hash, value };
    }
    if (got.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`${label}: transaction ${hash} failed`);
    }
    await sleep(1500);
  }
  throw new Error(`${label}: timed out waiting for ${hash}`);
}

const u32 = (v) => nativeToScVal(v, { type: "u32" });
const u64 = (v) => nativeToScVal(BigInt(v), { type: "u64" });
const i128 = (v) => nativeToScVal(BigInt(v), { type: "i128" });
const str = (v) => nativeToScVal(v, { type: "string" });
const bytes32 = (buf) => nativeToScVal(buf); // Buffer -> scvBytes (BytesN<32>)
const addr = (kp) => new Address(kp.publicKey()).toScVal();
const none = () => xdr.ScVal.scvVoid();
const sha256 = (buf) => createHash("sha256").update(buf).digest();
const caseRef = (k) => sha256(Buffer.from(`${DOCKETS[k]}|${DEMO_SALT}`));
const xlm = (n) => BigInt(n) * XLM;
const nowSecs = () => Math.floor(Date.now() / 1000);

function call(contractId, signer, method, args, label) {
  return submit(signer, new Contract(contractId).call(method, ...args), label ?? method);
}

// ---------- main ----------

async function main() {
  const latest = await server.getLatestLedger();
  const protocol = Number(latest.protocolVersion);
  log(`testnet ledger ${latest.sequence}, protocol ${protocol}`);
  if (protocol < MIN_PROTOCOL) {
    throw new Error(`testnet is on protocol ${protocol}; this build needs ${MIN_PROTOCOL}+`);
  }

  const wasm = readFileSync(join(ROOT, WASM_FILE));
  const wasmHash = sha256(wasm);
  log(`using ${WASM_FILE}, sha256 ${wasmHash.toString("hex")}`);

  // Fictional roles. In production the admin is a state court administrator
  // or a vendor trusted by courts, and clerks are court clerk offices.
  const admin = await fund("admin (demo)");
  const clerk1 = await fund("clerk office 1 (fictional county circuit clerk)");
  const clerk2 = await fund("clerk office 2 (fictional municipal court clerk)");
  const payerA = await fund("payer A (fictional)");
  const familyA = await fund("family member paying for A (fictional)");
  const payerB = await fund("payer B (fictional)");
  const payerC = await fund("payer C (fictional)");
  const victimA = await fund("victim A (fictional)");
  const victimB = await fund("victim B (fictional)");
  const victimC = await fund("victim C (fictional)");
  const court = await fund("court fund (fictional)");

  // 1. Upload wasm and deploy with the native XLM asset contract as the payment token.
  await submit(admin, Operation.uploadContractWasm({ wasm }), "upload wasm");
  const xlmSac = Asset.native().contractId(PASSPHRASE);
  const created = await submit(
    admin,
    Operation.createCustomContract({
      address: new Address(admin.publicKey()),
      wasmHash,
      salt: randomBytes(32),
      constructorArgs: [addr(admin), new Address(xlmSac).toScVal()],
    }),
    "deploy contract (admin, native XLM token)",
  );
  const contractId = created.value;
  log(`contract ${contractId}`);
  const c = (signer, method, args, label) => call(contractId, signer, method, args, label);

  // 2. Admin registers two clerk offices.
  await c(admin, "register_clerk", [addr(clerk1), str("Example County Circuit Clerk (fictional)")], "admin registers clerk office 1");
  await c(admin, "register_clerk", [addr(clerk2), str("Example Municipal Court Clerk (fictional)")], "admin registers clerk office 2");

  const open = async (clerk, k, payer, victim, totalXlm, bps, due, label) => {
    const r = await c(
      clerk,
      "open_case",
      [addr(clerk), bytes32(caseRef(k)), addr(payer), addr(victim), addr(court), i128(xlm(totalXlm)), u32(bps), due ? u64(due) : none()],
      label,
    );
    return Number(r.value);
  };
  const pay = async (id, from, amountXlm, memo, label) => {
    const r = await c(from, "pay", [u32(id), addr(from), i128(xlm(amountXlm)), bytes32(sha256(Buffer.from(memo)))], label);
    const receiptId = String(r.value?.id ?? "");
    if (receiptId) receiptTx[receiptId] = r.hash;
    return r;
  };

  // Case A: ends PaidInFull. 70% to the victim.
  const idA = await open(clerk1, "A", payerA, victimA, 120, 7_000, null, "A: clerk opens case, 120 XLM owed, 70% to victim");
  await pay(idA, payerA, 40, "A installment 1 (fictional memo)", "A: payer pays 40 XLM");
  await pay(idA, familyA, 50, "A installment 2 paid by family (fictional memo)", "A: family member pays 50 XLM for the payer");
  await pay(idA, payerA, 30, "A installment 3 (fictional memo)", "A: payer pays final 30 XLM, case PaidInFull");

  // Case B: stays Open with a due date. Clerk amends the total.
  const idB = await open(clerk1, "B", payerB, victimB, 300, 5_000, nowSecs() + 400 * 86_400, "B: clerk opens case, 300 XLM owed, 50% to victim, due date set");
  await pay(idB, payerB, 25, "B installment 1 (fictional memo)", "B: payer pays 25 XLM");
  await pay(idB, payerB, 25, "B installment 2 (fictional memo)", "B: payer pays 25 XLM");
  await c(
    clerk1,
    "amend_total",
    [u32(idB), i128(xlm(280)), bytes32(sha256(Buffer.from("B amended order, fictional")))],
    "B: clerk amends total to 280 XLM with reason hash",
  );

  // Case C: one payment, remainder waived. Then clerk office 2 is deactivated.
  const idC = await open(clerk2, "C", payerC, victimC, 200, 8_000, null, "C: clerk 2 opens case, 200 XLM owed, 80% to victim");
  await pay(idC, payerC, 20, "C installment 1 (fictional memo)", "C: payer pays 20 XLM");
  await c(
    clerk2,
    "waive_remainder",
    [u32(idC), bytes32(sha256(Buffer.from("C waiver order, fictional")))],
    "C: clerk 2 waives the remaining 180 XLM",
  );
  await c(admin, "deactivate_clerk", [addr(clerk2)], "admin deactivates clerk office 2");

  const out = {
    network: "testnet",
    rpcUrl: RPC_URL,
    protocolVersion: protocol,
    sorobanSdk: "30.1.0",
    contractId,
    contractUrl: `${EXPLORER}/contract/${contractId}`,
    wasmFile: WASM_FILE,
    wasmSha256: wasmHash.toString("hex"),
    paymentToken: xlmSac,
    deployedAt: new Date().toISOString(),
    note: "Every account, case and docket here is fictional demo data on testnet. No real money.",
    demoAccounts: {
      admin: admin.publicKey(),
      clerkOffice1: clerk1.publicKey(),
      clerkOffice2: clerk2.publicKey(),
      payerA: payerA.publicKey(),
      familyA: familyA.publicKey(),
      payerB: payerB.publicKey(),
      payerC: payerC.publicKey(),
      victimA: victimA.publicKey(),
      victimB: victimB.publicKey(),
      victimC: victimC.publicKey(),
      court: court.publicKey(),
    },
    demoCases: { paidInFull: idA, open: idB, waived: idC },
    demoDockets: DOCKETS,
    demoSalt: DEMO_SALT,
    receiptTx,
    transactions: txs,
  };
  mkdirSync(join(ROOT, "deployments"), { recursive: true });
  const json = JSON.stringify(out, null, 2) + "\n";
  writeFileSync(join(ROOT, "deployments/testnet.json"), json);
  writeFileSync(join(ROOT, "web/deployment.json"), json);
  log("wrote deployments/testnet.json and web/deployment.json");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
