// Independent BSC receipt confirmation and settlement reconciliation.
//
// The receipt provider is injected (a read-only chain client in production,
// a fake in tests). This module never settles, refunds, or registers: an
// ambiguous outcome stays unknown until a receipt proves it, and a
// mismatched receipt goes to manual review instead of triggering a refund.
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const DEFAULT_MIN_CONFIRMATIONS = 12;

function topicAddress(topic) {
  if (typeof topic !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(topic)) return null;
  return "0x" + topic.slice(-40).toLowerCase();
}

function validateSettlementReceipt({ record, receipt, confirmations, minConfirmations = DEFAULT_MIN_CONFIRMATIONS }) {
  if (!record || !receipt || typeof receipt !== "object") {
    return { ok: false, code: "RECEIPT_MISSING" };
  }
  const status = receipt.status;
  if (!(status === 1 || status === "0x1" || status === true)) {
    return { ok: false, code: "RECEIPT_FAILED" };
  }
  if (receipt.chainId !== undefined && Number(receipt.chainId) !== 56) {
    return { ok: false, code: "RECEIPT_CHAIN_MISMATCH" };
  }
  if (!record.settlementTxHash ||
      typeof receipt.transactionHash !== "string" ||
      receipt.transactionHash.toLowerCase() !== record.settlementTxHash.toLowerCase()) {
    return { ok: false, code: "RECEIPT_TX_MISMATCH" };
  }
  if (!Number.isInteger(confirmations) || confirmations < minConfirmations) {
    return { ok: false, code: "RECEIPT_PENDING_CONFIRMATIONS" };
  }
  if (!record.payer || !Array.isArray(receipt.logs)) {
    return { ok: false, code: "RECEIPT_TRANSFER_MISSING" };
  }
  const match = receipt.logs.some((log) => {
    if (!log || typeof log.address !== "string" ||
        log.address.toLowerCase() !== record.asset.toLowerCase() ||
        !Array.isArray(log.topics) || log.topics.length < 3 ||
        String(log.topics[0]).toLowerCase() !== TRANSFER_TOPIC) {
      return false;
    }
    if (topicAddress(log.topics[1]) !== record.payer.toLowerCase()) return false;
    if (topicAddress(log.topics[2]) !== record.payTo.toLowerCase()) return false;
    try {
      return BigInt(log.data) === BigInt(record.amount);
    } catch {
      return false;
    }
  });
  return match ? { ok: true, code: "RECEIPT_CONFIRMED" } : { ok: false, code: "RECEIPT_TRANSFER_MISMATCH" };
}

async function reconcileSettlement({ ledger, operationId, receiptProvider, minConfirmations }) {
  const record = ledger.get(operationId);
  if (!["settlement_pending", "settlement_unknown", "settled"].includes(record.state)) {
    return record;
  }
  if (!record.settlementTxHash) {
    return record.state === "settled"
      ? record
      : ledger.transition(operationId, "manual_review", { errorCode: "SETTLEMENT_TX_MISSING" });
  }
  const found = await receiptProvider(record.settlementTxHash);
  if (!found || !found.receipt) return record;
  const verdict = validateSettlementReceipt({
    record,
    receipt: found.receipt,
    confirmations: found.confirmations,
    minConfirmations,
  });
  if (verdict.ok) {
    return record.state === "settled"
      ? record
      : ledger.transition(operationId, "settled", { errorCode: null });
  }
  if (verdict.code === "RECEIPT_PENDING_CONFIRMATIONS") return record;
  return ledger.transition(operationId, "manual_review", { errorCode: verdict.code });
}

module.exports = {
  DEFAULT_MIN_CONFIRMATIONS,
  reconcileSettlement,
  validateSettlementReceipt,
};
