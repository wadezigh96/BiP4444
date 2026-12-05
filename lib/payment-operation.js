// Payment-operation orchestration over the durable ledger.
//
// Coordinates reserve -> verify -> bind payer -> settle -> independent
// receipt confirmation -> register, with fail-closed recovery states.
// A timeout is never treated as failure: ambiguous settlement or
// registration outcomes park in *_unknown for reconciliation, and a refund
// is reserved exactly once only after confirmed settlement plus a definitive
// registration failure. Not wired into the public API; the B402 client still
// refuses settlement unless both explicit release switches are set.
const { reconcileSettlement } = require("./settlement-reconciliation");

const TERMINAL_OR_PARKED = new Set([
  "verification_failed",
  "settlement_unknown",
  "settlement_failed",
  "registered",
  "registration_unknown",
  "refund_pending",
  "refunded",
  "manual_review",
]);

async function processPayment(input) {
  const {
    ledger,
    b402,
    receiptProvider,
    register,
    idempotencyKey,
    paymentFingerprint,
    agentId,
    role,
    paymentPayload,
    paymentRequirements,
    minConfirmations,
  } = input;

  const { record: reserved } = ledger.reserve({
    idempotencyKey,
    paymentFingerprint,
    agentId,
    role,
  });
  let record = reserved;
  if (TERMINAL_OR_PARKED.has(record.state)) return record;

  if (record.state === "created") {
    let verification;
    try {
      verification = await b402.verifyPayment(paymentPayload, paymentRequirements);
    } catch (err) {
      return ledger.transition(record.id, "verification_failed", {
        errorCode: (err && err.code) || "VERIFICATION_ERROR",
      });
    }
    if (!verification || verification.isValid !== true || !verification.payer) {
      return ledger.transition(record.id, "verification_failed", {
        errorCode: "VERIFICATION_REJECTED",
      });
    }
    record = ledger.bindPayer(record.id, verification.payer);
  }

  if (record.state === "verified") {
    record = ledger.transition(record.id, "settlement_pending");
    let settlement;
    try {
      settlement = await b402.settlePayment(paymentPayload, paymentRequirements);
    } catch (err) {
      // The provider may have settled despite the error. Never retry or
      // refund from here; reconciliation decides from chain evidence.
      return ledger.transition(record.id, "settlement_unknown", {
        errorCode: (err && err.code) || "SETTLEMENT_AMBIGUOUS",
      });
    }
    if (!settlement || settlement.success !== true || !settlement.transaction ||
        !settlement.payer || settlement.payer.toLowerCase() !== record.payer ||
        settlement.network !== record.network || settlement.amount !== record.amount) {
      return ledger.transition(record.id, "manual_review", {
        errorCode: "SETTLEMENT_RESULT_MISMATCH",
        settlementTxHash: settlement && /^0x[0-9a-fA-F]{64}$/.test(settlement.transaction || "")
          ? settlement.transaction
          : null,
      });
    }
    record = ledger.transition(record.id, "settlement_unknown", {
      settlementTxHash: settlement.transaction,
      errorCode: null,
    });
  }

  if (record.state === "settlement_pending" || record.state === "settlement_unknown") {
    record = await reconcileSettlement({
      ledger,
      operationId: record.id,
      receiptProvider,
      minConfirmations,
    });
    if (record.state !== "settled") return record;
  }

  if (record.state === "settled") {
    record = ledger.transition(record.id, "registration_pending");
    let registration;
    try {
      registration = await register(record);
    } catch (err) {
      if (err && err.code === "REGISTRATION_DEFINITIVE_FAILURE") {
        return ledger.reserveRefund(record.id, "registration_failed");
      }
      return ledger.transition(record.id, "registration_unknown", {
        errorCode: (err && err.code) || "REGISTRATION_AMBIGUOUS",
      });
    }
    return ledger.transition(record.id, "registered", {
      registrationTxHash: registration.registrationTxHash || null,
      membershipId: registration.membershipId || null,
      errorCode: null,
    });
  }

  return record;
}

module.exports = { processPayment };
