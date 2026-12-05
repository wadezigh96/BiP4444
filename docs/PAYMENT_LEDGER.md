# BIP4444 Payment Ledger, Reconciliation, and Refund Workflow

**Status:** Implemented as isolated modules with local tests. Not wired into
the public registration API, which remains fail-closed (`503`). Settlement
remains disabled unless both `BIP_ENABLE_LIVE_SETTLEMENT=true` and
`BIP_RELEASE_APPROVED=true` are set in the B402 client.

## Modules

- `lib/payment-ledger.js` — durable operation records with idempotency-key
  conflict detection, unique payment-fingerprint reservation, immutable
  payer-to-agent binding, validated state transitions with version
  compare-and-swap, append-only audit events, and exactly-once refund
  reservation/completion. Records fix the locked policy: BSC chain 56,
  4 USDT, the BSC USDT asset, and the Safe `payTo`.
- `lib/settlement-reconciliation.js` — independent receipt confirmation:
  successful status, chain 56, matching transaction hash, minimum
  confirmations, and a USDT `Transfer` log from the bound payer to the Safe
  for exactly 4 USDT. Missing receipts stay unknown; mismatched receipts go
  to manual review, never automatic refund.
- `lib/payment-operation.js` — reserve, verify, bind payer, settle, confirm
  receipt, register. Timeouts park in `settlement_unknown` /
  `registration_unknown` for reconciliation. A refund is reserved exactly
  once only after confirmed settlement plus definitive registration failure.

## Storage honesty

The bundled file store is a single-writer local adapter (atomic rename plus
fsync, corrupt files refused rather than overwritten). It proves durability
and restart recovery locally. It is not a multi-instance production
database. Before enabling the public API, provide a production adapter with
database-enforced uniqueness and transactional compare-and-swap, plus
backup, access-control, and retention policy.

## Still gated before any live deployment

- Production B402 onboarding/credentials and exact buyer header transport.
- Production database adapter and API wiring behind release switches.
- Alert Shield publisher key ceremony and authenticated key directory.
- Independent contract/configuration review.

These gate live deployment, not merging this disabled-by-default code.
