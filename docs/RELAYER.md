# BIP4444 Path A Relayer (x402 → registerFor)

**Status:** Building blocks implemented, production wiring disabled  
**Last updated:** 2026-10-21

## Purpose

Backend relayer that:

1. Receives a client x402 payment authorization (4 USDT to the Safe).
2. Calls B402 `/verify` then `/settle`.
3. On successful settlement, calls `BIPMembershipController.registerFor(...)` with the owner EIP-712 authorization.
4. If settlement succeeds but registration fails → marks the payment for **refund**.

## Locked parameters

| Item | Value |
|------|--------|
| Network | BSC mainnet (chain ID 56) |
| Price | 4 USDT (`4000000000000000000`) |
| Asset | `0x55d398326f99059fF775485246999027B3197955` |
| payTo (Safe) | `0xFf265912c76342c8469cE18aB9DF0B2f37d9373c` |
| Facilitator | B402 |

## Files

- `lib/b402-client.js` — signed B402 V2 verify/settle client (settlement gated off by default)
- `lib/payment-ledger.js` — durable idempotency, payer binding, refund reservation
- `lib/settlement-reconciliation.js` — independent BSC receipt confirmation
- `lib/payment-operation.js` — orchestration with fail-closed recovery states
- `scripts/relayer-x402-example.js` — disabled entry point (fails closed; the old placeholder skeleton was removed)

## Required environment variables

| Name | Purpose |
|------|---------|
| `B402_BASE_URL` | Facilitator base URL |
| `B402_API_KEY` / `B402_API_SECRET` | Or Binance RSA client credentials |
| `RELAYER_PRIVATE_KEY` | EOA authorized as `relayer` on the controller |
| `MEMBERSHIP_CONTROLLER_ADDRESS` | Deployed contract |
| `BSC_RPC_URL` | BSC JSON-RPC |

**Never commit these values.**

## B402 surfaces (notes)

There are currently two relevant surfaces:

1. **docs.b402.ai** — `https://facilitatorv3.b402.ai` (public-looking `/verify` + `/settle`)
2. **Binance official B402** — authenticated `/papi/v2/b402/*` (requires partner onboarding, RSA signing, IP whitelist)

Use the one that matches your credentials. `lib/b402-client.js` implements the Binance V2 envelope; exact buyer request-header transport and production onboarding still need to be pinned with the provider.

## Idempotency & refund

- Each payment gets a `paymentId`.
- Ledger tracks: `pending` → `settled` → `registered` (or `refund_required`).
- If settle succeeds but `registerFor` reverts, status becomes `refund_required`.
- Refund of 4 USDT to the original payer must be executed (Safe or manual process).

## Next steps before production

- [ ] Obtain real B402 production credentials/onboarding
- [ ] Deploy membership controller and `setRelayer(address, bool)`
- [ ] Production database adapter for the ledger (the file store is single-writer local only)
- [ ] Wire the HTTP API to the ledger/orchestrator behind release switches
- [ ] Execute refunds through the Safe/provider path (reservation workflow is implemented)
- [x] Negative payment tests with local fakes (wrong payer/amount, timeout, replay, refund-once)
- [ ] Rate limiting & monitoring

## Security

- Relayer key can only call `registerFor` (and pay gas). It cannot move the Safe funds alone (2-of-2).
- Never log full payment signatures or private keys.
- All B402 calls stay server-side.
