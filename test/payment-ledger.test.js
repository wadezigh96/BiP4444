const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  LedgerError,
  createFileStore,
  createMemoryStore,
  createPaymentLedger,
} = require("../lib/payment-ledger");

const FINGERPRINT = "a".repeat(64);
const PAYER = "0x1111111111111111111111111111111111111111";
const OTHER_PAYER = "0x2222222222222222222222222222222222222222";

function ledger(store = createMemoryStore()) {
  let n = 0;
  return createPaymentLedger({
    store,
    now: () => 1_700_000_000_000,
    idGen: () => `op-${++n}`,
  });
}

function reserve(l, overrides = {}) {
  return l.reserve({
    idempotencyKey: "key-1",
    paymentFingerprint: FINGERPRINT,
    agentId: "42",
    role: "agent",
    ...overrides,
  });
}

test("reserve fixes the locked 4 USDT BSC policy on the record", () => {
  const { record, created } = reserve(ledger());
  assert.equal(created, true);
  assert.equal(record.state, "created");
  assert.equal(record.chainId, 56);
  assert.equal(record.amount, "4000000000000000000");
  assert.equal(record.asset.toLowerCase(), "0x55d398326f99059ff775485246999027b3197955");
  assert.equal(record.payTo.toLowerCase(), "0xff265912c76342c8469ce18ab9df0b2f37d9373c");
  assert.equal(record.payer, null);
});

test("same idempotency key and request returns the same operation", () => {
  const l = ledger();
  const first = reserve(l);
  const second = reserve(l);
  assert.equal(second.created, false);
  assert.equal(second.record.id, first.record.id);
});

test("same idempotency key with a different request is rejected", () => {
  const l = ledger();
  reserve(l);
  assert.throws(
    () => reserve(l, { agentId: "43" }),
    (e) => e instanceof LedgerError && e.code === "IDEMPOTENCY_CONFLICT"
  );
});

test("the same payment fingerprint cannot be reserved for another agent", () => {
  const l = ledger();
  reserve(l);
  assert.throws(
    () => reserve(l, { idempotencyKey: "key-2", agentId: "43" }),
    (e) => e.code === "PAYMENT_ALREADY_RESERVED"
  );
});

test("invalid reserve inputs fail closed", () => {
  const l = ledger();
  for (const bad of [
    { agentId: "0" },
    { agentId: "-1" },
    { role: "bad role!" },
    { paymentFingerprint: "xyz" },
    { idempotencyKey: "" },
  ]) {
    assert.throws(() => reserve(l, bad), (e) => e.code === "LEDGER_INPUT_INVALID");
  }
});

test("payer binding is immutable once verified", () => {
  const l = ledger();
  const { record } = reserve(l);
  const bound = l.bindPayer(record.id, PAYER);
  assert.equal(bound.state, "verified");
  assert.equal(bound.payer, PAYER);
  assert.equal(l.bindPayer(record.id, PAYER).payer, PAYER);
  assert.throws(() => l.bindPayer(record.id, OTHER_PAYER), (e) => e.code === "PAYER_BINDING_CONFLICT");
});

test("illegal state transitions and stale versions are rejected", () => {
  const l = ledger();
  const { record } = reserve(l);
  assert.throws(
    () => l.transition(record.id, "registered"),
    (e) => e.code === "LEDGER_TRANSITION_INVALID"
  );
  const bound = l.bindPayer(record.id, PAYER);
  assert.throws(
    () => l.transition(record.id, "settlement_pending", {}, record.version),
    (e) => e.code === "LEDGER_VERSION_CONFLICT"
  );
  assert.equal(l.transition(record.id, "settlement_pending", {}, bound.version).state, "settlement_pending");
});

test("refund can be reserved exactly once, only after confirmed settlement", () => {
  const l = ledger();
  const { record } = reserve(l);
  assert.throws(() => l.reserveRefund(record.id, "registration_failed"), (e) => e.code === "LEDGER_TRANSITION_INVALID");
  l.bindPayer(record.id, PAYER);
  l.transition(record.id, "settlement_pending");
  l.transition(record.id, "settled", { settlementTxHash: "0x" + "b".repeat(64) });
  const pending = l.reserveRefund(record.id, "registration_failed");
  assert.equal(pending.state, "refund_pending");
  assert.equal(pending.refund.payer, PAYER);
  assert.equal(pending.refund.amount, "4000000000000000000");
  assert.equal(l.reserveRefund(record.id, "registration_failed").id, record.id);
  const done = l.completeRefund(record.id, "refund-ref-1");
  assert.equal(done.state, "refunded");
  assert.equal(l.completeRefund(record.id, "refund-ref-1").state, "refunded");
  assert.throws(() => l.completeRefund(record.id, "refund-ref-2"), (e) => e.code === "REFUND_ALREADY_COMPLETED");
});

test("file store survives restart and refuses a corrupt ledger", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bip-ledger-"));
  const file = path.join(dir, "ledger.json");
  const first = reserve(ledger(createFileStore(file)));
  const reopened = ledger(createFileStore(file));
  assert.equal(reopened.get(first.record.id).agentId, "42");
  assert.equal(reserve(reopened).created, false);
  fs.writeFileSync(file, "{not json");
  assert.throws(() => ledger(createFileStore(file)), (e) => e.code === "LEDGER_CORRUPT");
  assert.equal(fs.readFileSync(file, "utf8"), "{not json");
});

test("audit events record transitions without secret-bearing fields", () => {
  const l = ledger();
  const { record } = reserve(l);
  l.bindPayer(record.id, PAYER);
  const events = l.events(record.id);
  assert.deepEqual(events.map((e) => e.to), ["created", "verified"]);
  assert.equal(JSON.stringify(events).includes("signature"), false);
});
