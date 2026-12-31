// Restitution Receipts front end. Static, no build step, read only.
// With web/deployment.json present it reads the live contract over Soroban RPC.
// Without it, it runs web/sim.js (the contract rules in JavaScript) on fictional data.
import * as sim from "./sim.js";

const RPC_URL = "https://soroban-testnet.stellar.org";
const NETWORK_PASSPHRASE = "Test SDF Network ; September 2015";
const EXPLORER = "https://stellar.expert/explorer/testnet";
const SDK_SOURCES = [
  "https://cdn.jsdelivr.net/npm/@stellar/stellar-sdk@16.4.1/+esm",
  "https://esm.sh/@stellar/stellar-sdk@16.4.1",
];

// The earlier v1 proof in proofs/v1-2026-12-29.json. Made by the earlier v1
// code (a generic deposit and release escrow), not by restitution-ledger.
const V1_PROOF = {
  contractId: "CBVOOKWLK4OYJCR2ZZ6WWDACNDDXMEFURSASISS2QVJKVYIOCG5LEEZS",
  txs: [
    ["v1 upload", "54f4b15d1d49b426a5c4eb5fbdd62a0e7099ce0cdf240401c12e8091b52349a9"],
    ["v1 deploy", "bb1b7478adee16b656efb4e76c069d290b74bbccc9204c63634b97633f5fa417"],
    ["v1 deposit", "2202f28b25783db0819322b05f8c1800a7ad9465693856d08335f2c261fd6666"],
    ["v1 release", "34a2a93f035c558930fd2055f96687b99547dbef1bbc33a0c01060828dd3ea60"],
  ],
};

const ROLE_LABELS = {
  admin: "Admin (demo)",
  clerkOffice1: "Example County Circuit Clerk (fictional)",
  clerkOffice2: "Example Municipal Court Clerk (fictional)",
  payerA: "Payer A (fictional)",
  familyA: "Family member of Payer A (fictional)",
  payerB: "Payer B (fictional)",
  payerC: "Payer C (fictional)",
  victimA: "Victim A (fictional)",
  victimB: "Victim B (fictional)",
  victimC: "Victim C (fictional)",
  court: "Example County court fund (fictional)",
};

const state = {
  mode: "loading", // "live" | "sim"
  deployment: null,
  sdk: null,
  server: null,
  ledger: null, // sim ledger
  cases: [], // normalized cases with .receipts
  labels: new Map(),
  clerkNames: new Map(),
  selected: 1,
  salt: sim.DEMO_SALT,
};

// ---------------------------------------------------------------- dom helpers

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const $ = (id) => document.getElementById(id);
const xlm = (v) => `${sim.formatXlm(v)} XLM`;

function shortAddr(a) {
  const s = String(a);
  return /^[GC][A-Z2-7]{55}$/.test(s) ? `${s.slice(0, 4)}…${s.slice(-4)}` : s;
}

function who(a) {
  return state.labels.get(a) || shortAddr(a);
}

function fmtDate(sec) {
  const n = Number(sec);
  if (!n) return "None";
  return new Date(n * 1000).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}

function txLink(hash, label) {
  return h("a", { href: `${EXPLORER}/tx/${hash}`, target: "_blank", rel: "noopener" }, label || `${hash.slice(0, 10)}…`);
}

function toHex(bytes) {
  if (typeof bytes === "string") return bytes;
  return Array.from(bytes || [], (b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return toHex(new Uint8Array(buf));
}

const STATUS_TEXT = { Open: "Open", PaidInFull: "Paid in full", Waived: "Waived" };

// ---------------------------------------------------------------- live mode

async function loadDeployment() {
  try {
    const res = await fetch("./deployment.json", { cache: "no-store" });
    if (!res.ok) return null;
    const json = await res.json();
    return typeof json.contractId === "string" && /^C[A-Z2-7]{55}$/.test(json.contractId) ? json : null;
  } catch {
    return null;
  }
}

async function loadSdk() {
  let lastErr;
  for (const url of SDK_SOURCES) {
    try {
      const mod = await import(url);
      const ns = mod.rpc ? mod : mod.default;
      if (ns && ns.rpc && ns.Contract && ns.scValToNative) return ns;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("Could not load @stellar/stellar-sdk");
}

function friendlyError(err) {
  const text = typeof err === "string" ? err : err?.message || String(err);
  const m = text.match(/Error\(Contract, #(\d+)\)/);
  if (m && sim.ERROR_BY_CODE[m[1]]) {
    const { name, msg } = sim.ERROR_BY_CODE[m[1]];
    return `${msg} (${name})`;
  }
  return text.length > 240 ? text.slice(0, 240) + "…" : text;
}

/** Read-only call: simulate with a throwaway source account. Nothing is signed or sent. */
async function read(method, ...args) {
  const { Account, Keypair, TransactionBuilder, Contract, BASE_FEE, rpc, scValToNative } = state.sdk;
  const source = new Account(Keypair.random().publicKey(), "0");
  const tx = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(new Contract(state.deployment.contractId).call(method, ...args))
    .setTimeout(60)
    .build();
  const res = await state.server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(res)) throw new Error(friendlyError(res.error));
  return res.result?.retval ? scValToNative(res.result.retval) : undefined;
}

const scU32 = (v) => state.sdk.nativeToScVal(Number(v), { type: "u32" });
const scBytes = (u8) => state.sdk.nativeToScVal(u8);
const scAddr = (a) => new state.sdk.Address(a).toScVal();

const big = (v) => (v === undefined || v === null ? 0n : BigInt(v));
const statusOf = (raw) => (Array.isArray(raw) ? raw[0] : raw);

function normalizeCase(r) {
  return {
    id: Number(r.id),
    caseRef: toHex(r.case_ref),
    clerk: String(r.clerk),
    payer: String(r.payer),
    victim: String(r.victim),
    court: String(r.court),
    totalOwed: big(r.total_owed),
    paid: big(r.paid),
    victimPaid: big(r.victim_paid),
    courtPaid: big(r.court_paid),
    victimBps: Number(r.victim_bps),
    dueDate: r.due_date === undefined || r.due_date === null ? null : Number(r.due_date),
    openedAt: Number(r.opened_at),
    status: statusOf(r.status),
    receiptCount: Number(r.receipt_count),
    paidInFullAt: Number(r.paid_in_full_at),
    waivedAt: Number(r.waived_at),
    waivedAmount: big(r.waived_amount),
    amendments: Number(r.amendments),
  };
}

function normalizeReceipt(r) {
  return {
    id: Number(r.id),
    caseId: Number(r.case_id),
    index: Number(r.index),
    payerOfRecord: String(r.payer_of_record),
    from: String(r.from),
    amount: big(r.amount),
    victimAmount: big(r.victim_amount),
    courtAmount: big(r.court_amount),
    remainingAfter: big(r.remaining_after),
    paidAt: Number(r.paid_at),
    ledger: Number(r.ledger),
    memoHash: toHex(r.memo_hash),
  };
}

function normalizeCert(r) {
  return {
    caseId: Number(r.case_id),
    caseRef: toHex(r.case_ref),
    status: statusOf(r.status),
    clerk: String(r.clerk),
    totalOwed: big(r.total_owed),
    paid: big(r.paid),
    victimPaid: big(r.victim_paid),
    courtPaid: big(r.court_paid),
    waivedAmount: big(r.waived_amount),
    receiptCount: Number(r.receipt_count),
    paidInFullAt: Number(r.paid_in_full_at),
    waivedAt: Number(r.waived_at),
  };
}

async function fetchLive() {
  const count = Number(await read("case_count"));
  const cases = [];
  for (let start = 1; start <= count; start += 25) {
    const page = await read("list_cases", scU32(start), scU32(25));
    for (const raw of page || []) cases.push(normalizeCase(raw));
  }
  for (const c of cases) {
    c.receipts = [];
    for (let start = 1; start <= c.receiptCount; start += 25) {
      const page = await read("receipts", scU32(c.id), scU32(start), scU32(25));
      for (const raw of page || []) c.receipts.push(normalizeReceipt(raw));
    }
    if (!state.clerkNames.has(c.clerk)) {
      try {
        const clerk = await read("get_clerk", scAddr(c.clerk));
        state.clerkNames.set(c.clerk, String(clerk.name));
      } catch {
        /* name is optional */
      }
    }
  }
  return cases;
}

// ---------------------------------------------------------------- sim mode

async function startSim() {
  state.ledger = await sim.buildDemo(sha256Hex);
  state.labels = new Map();
  syncSim();
}

function syncSim() {
  state.cases = state.ledger.cases.map((c) => ({
    ...c,
    receipts: sim.receipts(state.ledger, c.id, 1, 1000),
  }));
  for (const [addr, rec] of state.ledger.clerks) state.clerkNames.set(addr, rec.name);
}

// ---------------------------------------------------------------- render

function render() {
  renderHeader();
  renderTabs();
  renderPanel();
  renderSimTools();
  renderRecord();
}

function renderHeader() {
  const badge = $("mode-badge");
  const banner = $("mode-banner");
  const link = $("contract-link");
  link.replaceChildren();
  if (state.mode === "live") {
    badge.textContent = "Live on testnet";
    badge.className = "badge live";
    const id = state.deployment.contractId;
    link.append(h("a", { href: `${EXPLORER}/contract/${id}`, target: "_blank", rel: "noopener" }, shortAddr(id)));
    banner.textContent = "Reading the live contract on Stellar testnet. Read only: no wallet, nothing is signed. All demo data is fictional.";
    banner.className = "banner live";
  } else {
    badge.textContent = "Simulation";
    badge.className = "badge sim";
    link.textContent = "pending deploy";
    banner.textContent = state.simReason || "Not deployed yet. Simulation mode with fictional data.";
    banner.className = "banner";
  }
  banner.hidden = false;
}

function renderTabs() {
  const box = $("case-tabs");
  box.replaceChildren();
  if (!state.cases.length) {
    box.append(h("p", { class: "empty" }, "No cases yet."));
    return;
  }
  for (const c of state.cases) {
    const pct = sim.percentPaid(c);
    box.append(
      h(
        "button",
        {
          class: "case-tab",
          role: "tab",
          type: "button",
          "aria-selected": String(c.id === state.selected),
          onclick: () => {
            state.selected = c.id;
            renderTabs();
            renderPanel();
          },
        },
        h("span", { class: "t-top" }, h("span", { class: "t-title" }, `Case ${c.id}`), h("span", { class: `status ${c.status}` }, STATUS_TEXT[c.status])),
        h("span", { class: "t-sub" }, `${who(c.payer)} · ${xlm(c.paid)} of ${xlm(c.totalOwed)}`),
        h("span", { class: "mini-bar", "aria-hidden": "true" }, h("span", { style: `width:${Math.min(100, pct)}%` })),
      ),
    );
  }
}

function donut(victim, court) {
  const total = victim + court;
  const r = 46;
  const circ = 2 * Math.PI * r;
  const vFrac = total > 0n ? Number((victim * 10000n) / total) / 10000 : 0;
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 120 120");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", `Paid so far: victim ${xlm(victim)}, court ${xlm(court)}`);
  const ring = (color, len, offset) => {
    const c = document.createElementNS(ns, "circle");
    c.setAttribute("cx", "60");
    c.setAttribute("cy", "60");
    c.setAttribute("r", String(r));
    c.setAttribute("fill", "none");
    c.setAttribute("stroke", color);
    c.setAttribute("stroke-width", "16");
    c.setAttribute("stroke-dasharray", `${len} ${circ - len}`);
    c.setAttribute("stroke-dashoffset", String(offset));
    c.setAttribute("transform", "rotate(-90 60 60)");
    return c;
  };
  svg.append(ring("#ece4cc", circ, 0));
  if (total > 0n) {
    svg.append(ring("#a9823a", circ * (1 - vFrac), -circ * vFrac));
    if (vFrac > 0) svg.append(ring("#1f5c40", circ * vFrac, 0));
  }
  return svg;
}

function renderPanel() {
  const panel = $("case-panel");
  panel.replaceChildren();
  const c = state.cases.find((x) => x.id === state.selected) || state.cases[0];
  if (!c) return;
  state.selected = c.id;

  const remaining = c.totalOwed - c.paid - c.waivedAmount;
  const pct = (v) => (c.totalOwed > 0n ? Number((v * 10000n) / c.totalOwed) / 100 : 0);
  const victimPct = (c.victimBps / 100).toFixed(c.victimBps % 100 ? 2 : 0);
  const courtPct = ((10000 - c.victimBps) / 100).toFixed(c.victimBps % 100 ? 2 : 0);

  panel.append(
    h(
      "div",
      { class: "panel-head" },
      h(
        "div",
        {},
        h("h3", {}, `Case ${c.id}: ${who(c.payer)}`),
        h("p", { class: "ref" }, "Case reference hash ", h("span", { class: "mono" }, c.caseRef)),
      ),
      h("div", { class: `stamp ${c.status}` }, STATUS_TEXT[c.status]),
    ),
    h(
      "div",
      { class: "progress-wrap" },
      h(
        "div",
        { class: "progress-label" },
        h("span", {}, h("strong", {}, xlm(c.paid)), ` paid of ${xlm(c.totalOwed)}`),
        h("span", {}, `${sim.percentPaid(c)}%`),
      ),
      h(
        "div",
        { class: "progress", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(sim.percentPaid(c)), "aria-label": "Paid versus owed" },
        h("span", { class: "seg-v", style: `width:${pct(c.victimPaid)}%` }),
        h("span", { class: "seg-c", style: `width:${pct(c.courtPaid)}%` }),
        h("span", { class: "seg-w", style: `width:${pct(c.waivedAmount)}%` }),
      ),
      h(
        "div",
        { class: "legend" },
        h("span", {}, h("i", { class: "v" }), `To victim ${xlm(c.victimPaid)}`),
        h("span", {}, h("i", { class: "c" }), `To court ${xlm(c.courtPaid)}`),
        c.waivedAmount > 0n ? h("span", {}, h("i", { class: "w" }), `Waived ${xlm(c.waivedAmount)}`) : null,
        h("span", {}, `Still owed ${xlm(remaining)}`),
      ),
    ),
    h(
      "dl",
      { class: "facts" },
      fact("Payer of record", who(c.payer)),
      fact("Victim", who(c.victim)),
      fact("Court", who(c.court)),
      fact("Clerk office", state.clerkNames.get(c.clerk) || who(c.clerk)),
      fact("Opened", fmtDate(c.openedAt)),
      fact("Due date", c.dueDate ? fmtDate(c.dueDate) : "None set"),
      fact("Receipts", String(c.receiptCount)),
      fact("Amendments", String(c.amendments)),
    ),
    h(
      "div",
      { class: "split" },
      donut(c.victimPaid, c.courtPaid),
      h(
        "div",
        {},
        h("h4", {}, `Split rule: ${victimPct}% victim, ${courtPct}% court`),
        h("p", {}, "Every payment is split in the same call that moves it. The contract keeps no balance."),
        h("p", { class: "rule-note" }, "Rounding: after each payment the victim has exactly floor(total paid × share), and the court gets the rest. Many small payments never drift by a stroop."),
      ),
    ),
    h("h4", { class: "receipts-h" }, `Receipts (${c.receipts.length})`),
    c.receipts.length ? h("ol", { class: "receipt-list" }, c.receipts.map((r) => receiptRow(r, c))) : h("p", { class: "empty" }, "No payments yet."),
    certificateBlock(c, remaining),
  );
}

function fact(label, value) {
  return h("div", {}, h("dt", {}, label), h("dd", {}, value));
}

function receiptRow(r, c) {
  const onBehalf = r.from !== r.payerOfRecord;
  const tx = state.mode === "live" ? state.deployment.receiptTx?.[String(r.id)] : null;
  return h(
    "li",
    { class: "receipt" },
    h("span", { class: "r-no" }, `#${r.id}`),
    h(
      "span",
      { class: "r-main" },
      h("span", { class: "r-amt" }, xlm(r.amount)),
      h("span", { class: "r-split" }, h("span", { class: "v" }, `Victim ${xlm(r.victimAmount)}`), " + ", h("span", { class: "c" }, `Court ${xlm(r.courtAmount)}`)),
      h(
        "span",
        { class: "r-meta" },
        `${fmtDate(r.paidAt)} · payment ${r.index} of case ${c.id} · from ${who(r.from)}`,
        onBehalf ? ` on behalf of ${who(r.payerOfRecord)}` : "",
      ),
    ),
    h(
      "span",
      { class: "r-right" },
      "Balance after",
      h("strong", {}, xlm(r.remainingAfter)),
      tx ? txLink(tx, "View tx") : state.mode === "sim" ? h("span", { class: "hint" }, "simulated") : null,
    ),
  );
}

function certificateBlock(c, remaining) {
  if (c.status === "Open") {
    return h(
      "div",
      { class: "cert-pending" },
      h("strong", {}, "No certificate yet. "),
      `${xlm(remaining)} still owed. The certificate appears the moment the balance reaches zero, or if the clerk waives the remainder.`,
    );
  }
  let cert;
  try {
    cert = state.mode === "sim" ? sim.certificate(state.ledger, c.id) : c.certificate;
  } catch {
    cert = null;
  }
  if (!cert) return h("div", { class: "cert-pending" }, "Certificate could not be read.");
  return certificateCard(cert);
}

function certificateCard(x) {
  const paidFull = x.status === "PaidInFull";
  const n = x.receiptCount;
  const payments = `${n} recorded payment${n === 1 ? "" : "s"}`;
  const id = state.deployment?.contractId;
  return h(
    "div",
    { class: "certificate" },
    h("div", { class: `seal ${state.mode === "sim" ? "sim" : ""}` }, state.mode === "sim" ? "Simulated, not on chain" : "Read from Stellar testnet"),
    h("div", { class: "cert-kicker" }, "Restitution Ledger certificate"),
    h("h4", {}, paidFull ? "Paid in full" : "Balance waived"),
    h(
      "p",
      { class: "cert-body" },
      paidFull
        ? `All ${xlm(x.totalOwed)} owed on case ${x.caseId} was paid in ${payments}, completed ${fmtDate(x.paidInFullAt)}.`
        : `${xlm(x.paid)} was paid on case ${x.caseId} in ${payments}. The clerk waived the remaining ${xlm(x.waivedAmount)} on ${fmtDate(x.waivedAt)}.`,
    ),
    h(
      "dl",
      {},
      fact("Case reference hash", h("span", { class: "mono" }, x.caseRef)),
      fact("Total owed", xlm(x.totalOwed)),
      fact("Paid", xlm(x.paid)),
      fact("To victim", xlm(x.victimPaid)),
      fact("To court", xlm(x.courtPaid)),
      fact("Clerk office", state.clerkNames.get(x.clerk) || who(x.clerk)),
      fact(
        "Verify",
        state.mode === "live" && id
          ? h("span", {}, `certificate(${x.caseId}) on `, h("a", { href: `${EXPLORER}/contract/${id}`, target: "_blank", rel: "noopener" }, shortAddr(id)))
          : "certificate(case_id) on the contract, once deployed",
      ),
    ),
  );
}

// ---------------------------------------------------------------- sim tools

function renderSimTools() {
  const box = $("sim-tools");
  box.hidden = state.mode !== "sim";
  if (box.hidden) return;
  for (const id of ["pay-case", "clerk-case"]) {
    const sel = $(id);
    const prev = sel.value;
    sel.replaceChildren(...state.cases.map((c) => h("option", { value: String(c.id) }, `Case ${c.id} (${STATUS_TEXT[c.status]}, ${xlm(c.totalOwed - c.paid - c.waivedAmount)} owed)`)));
    sel.value = prev && state.cases.some((c) => String(c.id) === prev) ? prev : String(state.selected);
  }
}

function out(id, ok, text) {
  const el = $(id);
  el.className = `tool-out ${ok ? "ok" : "err"}`;
  el.textContent = text;
}

const now = () => Math.floor(Date.now() / 1000);
const STRANGER = "Someone else (fictional)";

function setupSimTools() {
  $("pay-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const id = Number($("pay-case").value);
    const amount = sim.parseXlm($("pay-amount").value);
    if (amount === null || amount === 0n) return out("pay-out", false, "Enter an amount in XLM, like 25 or 12.5.");
    const as = new FormData(e.target).get("pay-as");
    try {
      const c = sim.getCase(state.ledger, id);
      const from = as === "family" ? sim.DEMO.people.familyA : c.payer;
      const caller = as === "stranger" ? STRANGER : from;
      const r = sim.pay(state.ledger, caller, { caseId: id, from, amount }, now());
      out("pay-out", true, `Receipt #${r.id}: ${xlm(r.victimAmount)} to the victim, ${xlm(r.courtAmount)} to the court. ${xlm(r.remainingAfter)} left.`);
      state.selected = id;
    } catch (err) {
      out("pay-out", false, err.message);
    }
    syncSim();
    render();
  });

  $("clerk-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const action = e.submitter?.dataset.action || "amend";
    const id = Number($("clerk-case").value);
    const reason = $("clerk-reason").value.trim() || "No reason given (fictional)";
    const reasonHash = await sha256Hex(reason);
    try {
      const c = sim.getCase(state.ledger, id);
      if (action === "waive") {
        const w = sim.waiveRemainder(state.ledger, c.clerk, id, reasonHash, now());
        out("clerk-out", true, `Waived ${xlm(w)}. Case ${id} is settled. Reason hash ${reasonHash.slice(0, 12)}…`);
      } else {
        const total = sim.parseXlm($("clerk-total").value);
        if (total === null) return out("clerk-out", false, "Enter the new total in XLM.");
        sim.amendTotal(state.ledger, c.clerk, id, total, reasonHash, now());
        out("clerk-out", true, `Total for case ${id} is now ${xlm(total)}. Reason hash ${reasonHash.slice(0, 12)}…`);
      }
      state.selected = id;
    } catch (err) {
      out("clerk-out", false, err.message);
    }
    syncSim();
    render();
  });

  $("open-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const docket = $("open-docket").value.trim();
    const total = sim.parseXlm($("open-total").value);
    const share = Number($("open-share").value);
    if (!docket) return out("open-out", false, "Enter a fictional docket reference.");
    if (total === null) return out("open-out", false, "Enter the total owed in XLM.");
    if (!Number.isFinite(share)) return out("open-out", false, "Enter the victim share as a percent, 0 to 100.");
    const n = state.ledger.cases.length + 1;
    const payer = `New payer ${n} (fictional)`;
    state.ledger.balances.set(payer, 1000n * sim.STROOPS);
    try {
      const id = sim.openCase(
        state.ledger,
        sim.DEMO.clerk,
        {
          clerk: sim.DEMO.clerk,
          caseRef: await sha256Hex(`${docket}|${sim.DEMO_SALT}`),
          payer,
          victim: `New victim ${n} (fictional)`,
          court: sim.DEMO.people.court,
          totalOwed: total,
          victimBps: Math.round(share * 100),
        },
        now(),
      );
      out("open-out", true, `Opened case ${id}. ${payer} starts with 1,000 test XLM in the simulation.`);
      state.selected = id;
    } catch (err) {
      out("open-out", false, err.message);
    }
    syncSim();
    render();
  });

  $("reset-btn").addEventListener("click", async () => {
    await startSim();
    state.selected = 1;
    for (const id of ["pay-out", "clerk-out", "open-out"]) $(id).textContent = "";
    render();
  });
}

// ---------------------------------------------------------------- verify

function setupVerify() {
  $("verify-salt").value = state.salt;
  document.querySelectorAll("[data-docket]").forEach((b) =>
    b.addEventListener("click", () => {
      $("verify-docket").value = b.dataset.docket;
      $("verify-salt").value = state.salt;
    }),
  );
  $("verify-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const box = $("verify-out");
    const docket = $("verify-docket").value.trim();
    const salt = $("verify-salt").value;
    if (!docket) {
      box.replaceChildren(h("p", { class: "verify-msg err" }, "Enter a docket reference."));
      return;
    }
    const hex = await sha256Hex(`${docket}|${salt}`);
    const hashLine = h("p", { class: "hashline" }, "SHA-256 of docket|salt: ", h("span", { class: "mono" }, hex));
    try {
      let cert;
      if (state.mode === "live") cert = normalizeCert(await read("certificate_by_ref", scBytes(hexToBytes(hex))));
      else cert = sim.certificateByRef(state.ledger, hex);
      box.replaceChildren(hashLine, certificateCard(cert));
    } catch (err) {
      box.replaceChildren(hashLine, h("p", { class: "verify-msg err" }, err.message || friendlyError(err)));
    }
  });
}

// ---------------------------------------------------------------- record

function renderRecord() {
  const body = $("record-body");
  body.replaceChildren();
  if (state.mode === "live") {
    const d = state.deployment;
    body.append(
      h(
        "p",
        {},
        "Contract ",
        h("a", { href: d.contractUrl || `${EXPLORER}/contract/${d.contractId}`, target: "_blank", rel: "noopener", class: "mono" }, d.contractId),
        ` deployed ${d.deployedAt ? fmtDate(Date.parse(d.deployedAt) / 1000) : ""}. Wasm SHA-256 `,
        h("span", { class: "mono" }, d.wasmSha256 || "unknown"),
        ".",
      ),
      h("ul", { class: "tx-list" }, (d.transactions || []).map((t) => h("li", {}, h("span", {}, t.label), txLink(t.hash)))),
    );
  } else {
    body.append(
      h("p", {}, "restitution-ledger contract: ", h("strong", {}, "pending deploy"), ". Run scripts/deploy-and-seed.mjs to deploy a copy and seed this same fictional story on testnet. The page then reads it live."),
    );
  }
  body.append(
    h(
      "div",
      { class: "v1" },
      h("h3", {}, "Earlier v1 proof (not this contract)"),
      h("p", {}, "Made on Dec 29, 2026 by the earlier v1 code, a generic deposit and release escrow that this rebuild replaced. Kept as the record of the first testnet deploy. File: proofs/v1-2026-12-29.json."),
      h(
        "ul",
        { class: "tx-list" },
        h("li", {}, h("span", {}, "v1 contract"), h("a", { href: `${EXPLORER}/contract/${V1_PROOF.contractId}`, target: "_blank", rel: "noopener" }, `${V1_PROOF.contractId.slice(0, 10)}…`)),
        V1_PROOF.txs.map(([label, hash]) => h("li", {}, h("span", {}, label), txLink(hash))),
      ),
    ),
  );
}

// ---------------------------------------------------------------- boot

async function refresh() {
  if (state.mode === "live") {
    try {
      const cases = await fetchLive();
      for (const c of cases) {
        if (c.status !== "Open") {
          try {
            c.certificate = normalizeCert(await read("certificate", scU32(c.id)));
          } catch {
            c.certificate = null;
          }
        }
      }
      state.cases = cases;
    } catch (err) {
      state.mode = "sim";
      state.simReason = `Could not read the live contract (${friendlyError(err)}). Simulation mode with fictional data.`;
      await startSim();
    }
  } else {
    syncSim();
  }
  render();
}

async function main() {
  const dep = await loadDeployment();
  if (dep) {
    state.deployment = dep;
    state.mode = "live";
    if (dep.demoSalt) state.salt = dep.demoSalt;
    for (const [role, addr] of Object.entries(dep.demoAccounts || {})) {
      if (ROLE_LABELS[role]) state.labels.set(addr, ROLE_LABELS[role]);
    }
    try {
      state.sdk = await loadSdk();
      state.server = new state.sdk.rpc.Server(dep.rpcUrl || RPC_URL);
    } catch (err) {
      state.mode = "sim";
      state.simReason = "Could not load the Stellar SDK. Simulation mode with fictional data.";
    }
  } else {
    state.mode = "sim";
  }
  if (state.mode === "sim") await startSim();
  setupSimTools();
  setupVerify();
  $("refresh-btn").addEventListener("click", refresh);
  await refresh();
}

main();
