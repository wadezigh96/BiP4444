const test = require("node:test");
const assert = require("node:assert/strict");
const { createMemoryStore, createPaymentLedger } = require("../lib/payment-ledger");
const { processPayment } = require("../lib/payment-operation");

const PAYER = "0x1111111111111111111111111111111111111111";
const TX = "0x" + "b".repeat(64);
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

function topicAddress(address) {
  return "0x" + "0".repeat(24) + address.slice(2).toLowerCase();
}

function goodReceipt() {
  return {
    receipt: {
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
    },
    confirmations: 12,
  };
}

function setup(b402Overrides = {}, extra = {}) {
  const ledger = createPaymentLedger({ store: createMemoryStore(), idGen: () => "op-1" });
  const calls = { verify: 0, settle: 0, register: 0 };
  const b402 = {
    async verifyPayment() {
      calls.verify += 1;
      return { isValid: true, payer: PAYER };
    },
    async settlePayment() {
      calls.settle += 1;
      return { success: true, payer: PAYER, transaction: TX, network: "eip155:56", amount: "4000000000000000000" };
    },
    ...b402Overrides,
  };
  const input = {
    ledger,
    b402,
    receiptProvider: async () => goodReceipt(),
    register: async () => {
      calls.register += 1;
      return { registrationTxHash: "0x" + "d".repeat(64), membershipId: "7" };
    },
    idempotencyKey: "key-1",
    paymentFingerprint: "a".repeat(64),
    agentId: "42",
    role: "agent",
    paymentPayload: { opaque: true },
    paymentRequirements: { opaque: true },
    ...extra,
  };
  return { ledger, calls, input };
}

test("happy path settles, confirms the receipt, and registers once", async () => {
  const { calls, input } = setup();
  const record = await processPayment(input);
  assert.equal(record.state, "registered");
  assert.deepEqual(calls, { verify: 1, settle: 1, register: 1 });
  const again = await processPayment(input);
  assert.equal(again.state, "registered");
  assert.deepEqual(calls, { verify: 1, settle: 1, register: 1 });
});

test("invalid verification never settles or registers", async () => {
  const { calls, input } = setup({
    async verifyPayment() {
      calls.verify += 1;
      return { isValid: false, payer: PAYER };
    },
  });
  const record = await processPayment(input);
  assert.equal(record.state, "verification_failed");
  assert.equal(calls.settle, 0);
  assert.equal(calls.register, 0);
});

test("settlement payer mismatch goes to manual review without registering", async () => {
  const { calls, input } = setup({
    async settlePayment() {
      calls.settle += 1;
      return { success: true, payer: "0x2222222222222222222222222222222222222222", transaction: TX, network: "eip155:56", amount: "4000000000000000000" };
    },
  });
  const record = await processPayment(input);
  assert.equal(record.state, "manual_review");
  assert.equal(calls.register, 0);
});

test("settlement timeout becomes unknown: no retry settle, no refund, no register", async () => {
  const { ledger, calls, input } = setup({
    async settlePayment() {
      calls.settle += 1;
      const err = new Error("timeout");
      err.code = "B402_TRANSPORT_ERROR";
      throw err;
    },
  });
  const record = await processPayment(input);
  assert.equal(record.state, "settlement_unknown");
  assert.equal(record.refund, null);
  const again = await processPayment(input);
  assert.equal(again.state, "settlement_unknown");
  assert.equal(calls.settle, 1);
  assert.equal(calls.register, 0);
  assert.equal(ledger.get(record.id).state, "settlement_unknown");
});

test("unconfirmed receipt does not register", async () => {
  const { calls, input } = setup({}, { receiptProvider: async () => null });
  const record = await processPayment(input);
  assert.equal(record.state, "settlement_unknown");
  assert.equal(calls.register, 0);
});

test("definitive registration failure after settlement reserves exactly one refund", async () => {
  const { calls, input } = setup({}, {
    register: async () => {
      calls.register += 1;
      const err = new Error("cap reached");
      err.code = "REGISTRATION_DEFINITIVE_FAILURE";
      throw err;
    },
  });
  const record = await processPayment(input);
  assert.equal(record.state, "refund_pending");
  assert.equal(record.refund.payer, PAYER);
  const again = await processPayment(input);
  assert.equal(again.state, "refund_pending");
  assert.equal(calls.settle, 1);
  assert.equal(calls.register, 1);
});

test("ambiguous registration failure does not refund automatically", async () => {
  const { input } = setup({}, {
    register: async () => {
      throw new Error("rpc timeout");
    },
  });
  const record = await processPayment(input);
  assert.equal(record.state, "registration_unknown");
  assert.equal(record.refund, null);
});
