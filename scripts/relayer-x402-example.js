#!/usr/bin/env node
/**
 * BIP4444 relayer entry point: intentionally disabled.
 *
 * The previous skeleton assumed B402 verification success, used a placeholder
 * settlement transaction, an in-memory ledger, and the superseded
 * registerFor(agentId) ABI. Running it could have suggested a payment flow
 * that never actually verified or settled anything, so it now fails closed.
 *
 * The reviewed building blocks are:
 *   - lib/b402-client.js              (signed B402 V2 verify/settle, gated)
 *   - lib/payment-ledger.js           (durable idempotency + payer binding)
 *   - lib/settlement-reconciliation.js (independent receipt confirmation)
 *   - lib/payment-operation.js        (orchestration + refund reservation)
 *
 * Production wiring still requires B402 onboarding/credentials, a production
 * database adapter, the owner-consent registration call, and explicit
 * release approval. No payment or chain transaction is attempted here.
 */
if (require.main === module) {
  console.error(
    "Relayer disabled: production B402 onboarding and release gates are not complete. " +
      "No payment was requested or processed."
  );
  process.exit(1);
}

module.exports = {};
