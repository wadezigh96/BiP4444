const test = require("node:test");
const assert = require("node:assert/strict");
const { createMemoryStore, createPaymentLedger } = require("../lib/payment-ledger");
const {
  reconcileSettlement,
  validateSettlementReceipt,
} = require("../lib/settlement-reconciliation");

const PAYER = "0x1111111111111111111111111111111111111111";
const TX = "0x" + "b".repeat(64);
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

function topicAddress(address) {
  return "0x" + "0".repeat(24) + address.slice(2).toLowerCase();
}

function settledRecord() {
  const ledger = createPaymentLedger({ store: createMemoryStore(), idGen: () => "op-1" });
  const { record } = ledger.reserve({
    idempotencyKey: "k",
    paymentFingerprint: "a".repeat(64),
    agentId: "42",
    role: "agent",
  });
  ledger.bindPayer(record.id, PAYER);
  ledger.transition(record.id, "settlement_pending");
  ledger.transition(record.id, "settlement_unknown", { settlementTxHash: TX, errorCode: "TIMEOUT" });
  return { ledger, record: ledger.get(record.id) };
}

function receipt(overrides = {}) {
  return {
    transactionHash: TX,
    status: 1,
    chainId: 56,
    blockNumber: 100,
    logs: [{
      address: "0x55d398326f99059fF775485246999027B3197955",
      topics: [
        TRANSFER_TOPIC,
        topicAddress(PAYER),
        topicAddress("0xFf265912c76342c8469cE18aB9DF0B2f37d9373c"),
      ],
      data: "0x" + (4000000000000000000n).toString(16).padStart(64, "0"),
    }],
    ...overrides,
  };
}

test("a matching confirmed Transfer receipt validates", () => {
  const { record } = settledRecord();
  const result = validateSettlementReceipt({ record, receipt: receipt(), confirmations: 12 });
  assert.equal(result.ok, true);
});

test("wrong amount, recipient, payer, asset, chain, or status never validates", () => {
  const { record } = settledRecord();
  const variants = [
    receipt({ status: 0 }),
    receipt({ chainId: 97 }),
    receipt({ transactionHash: "0x" + "c".repeat(64) }),
    receipt({ logs: [{ ...receipt().logs[0], data: "0x" + (1n).toString(16).padStart(64, "0") }] }),
    receipt({ logs: [{ ...receipt().logs[0], topics: [TRANSFER_TOPIC, topicAddress(PAYER), topicAddress(PAYER)] }] }),
    receipt({ logs: [{ ...receipt().logs[0], topics: [TRANSFER_TOPIC, topicAddress("0x2222222222222222222222222222222222222222"), receipt().logs[0].topics[2]] }] }),
    receipt({ logs: [{ ...receipt().logs[0], address: PAYER }] }),
    receipt({ logs: [] }),
  ];
  for (const bad of variants) {
    assert.equal(validateSettlementReceipt({ record, receipt: bad, confirmations: 12 }).ok, false);
  }
});

test("insufficient confirmations are pending, not settled", () => {
  const { record } = settledRecord();
  const result = validateSettlementReceipt({ record, receipt: receipt(), confirmations: 2, minConfirmations: 12 });
  assert.deepEqual(result, { ok: false, code: "RECEIPT_PENDING_CONFIRMATIONS" });
});

test("reconciliation settles an unknown operation from a valid receipt", async () => {
  const { ledger, record } = settledRecord();
  const result = await reconcileSettlement({
    ledger,
    operationId: record.id,
    receiptProvider: async () => ({ receipt: receipt(), confirmations: 12 }),
  });
  assert.equal(result.state, "settled");
  assert.equal(ledger.get(record.id).state, "settled");
});

test("missing receipt leaves the operation unknown for later reconciliation", async () => {
  const { ledger, record } = settledRecord();
  const result = await reconcileSettlement({
    ledger,
    operationId: record.id,
    receiptProvider: async () => null,
  });
  assert.equal(result.state, "settlement_unknown");
});

test("a mismatched receipt sends the operation to manual review, never refund", async () => {
  const { ledger, record } = settledRecord();
  const result = await reconcileSettlement({
    ledger,
    operationId: record.id,
    receiptProvider: async () => ({ receipt: receipt({ status: 0 }), confirmations: 12 }),
  });
  assert.equal(result.state, "manual_review");
  assert.equal(ledger.get(record.id).refund, null);
});
