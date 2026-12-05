# Deploy BIPAgentIDGate to BSC Mainnet — Operator Guide

One page, in order. Estimated total time: ~20 minutes.
Estimated cost: **≈ 0.00011 BNB** deployment gas (fork-simulated
2026-11-23, see `docs/evidence/FORK_REHEARSAL_2026-11-23.md`) — keep
~0.005 BNB in the deployer wallet to be safe.

## Roles

- **Deployer EOA** — any wallet you control with a little BNB. It only
  deploys; ownership moves to the Safe right after. Never share its
  private key with anyone, including in chat.
- **BIP4444-Treasury Safe** — `0xFf265912c76342c8469cE18aB9DF0B2f37d9373c`
  (2-of-2 Safe, verified on-chain 2026-11-23). It becomes:
  1. the **owner** of BIPAgentIDGate (pause power only) after step 4,
  2. the **reward receiving address** in the hackathon submission form,
  3. the existing x402 `payTo` for membership payments.
  A Safe cannot deploy contracts by itself — that is what the EOA is for.

## Steps

1. **Merge the current PRs** (gate + inscription marketplace), then:
   ```bash
   forge install
   forge test        # expect: 92 passed
   ```
2. **Set secrets locally** (your terminal only):
   ```bash
   export DEPLOYER_PRIVATE_KEY=<your EOA private key>
   export BSCSCAN_API_KEY=<your BscScan API key>   # for verification
   ```
3. **Deploy + verify on BscScan:**
   ```bash
   forge script scripts/DeployAgentIDGate.s.sol:DeployAgentIDGate \
     --rpc-url https://bsc-dataseed.binance.org \
     --private-key $DEPLOYER_PRIVATE_KEY \
     --broadcast --verify
   ```
   Save the printed gate address.
4. **Move ownership to the Treasury Safe** (from the deployer EOA):
   ```bash
   cast send <GATE_ADDRESS> "transferOwnership(address)" \
     0xFf265912c76342c8469cE18aB9DF0B2f37d9373c \
     --rpc-url https://bsc-dataseed.binance.org \
     --private-key $DEPLOYER_PRIVATE_KEY
   ```
5. **Activate the demo:** set `GATE_ADDRESS` in
   `public/js/agent-id-gate.js` to the deployed address, commit, push
   (Vercel redeploys bips4444.vercel.app automatically).
6. **Self-test:** claim your Agent ID in the Binance App, open
   `/agent-id-demo.html`, connect, `Register as operator` — you should
   claim Founding seat #1 and see `uniqueAgentIDInteractors() = 1`.
7. **Submit** the hackathon form using `docs/SUBMISSION_PACK.md`
   (reward address = the Treasury Safe above) **before
   2026-12-09 08:00 UTC**. If the marketplace below is deployed in time,
   include its address too; otherwise submit the gate alone and update
   the form if the platform allows edits.

---

# Part 2 — Deploy BIPInscriptionMarketplace

Deploy AFTER the gate: the marketplace reads every PASS check from the
gate contract. Same deployer EOA, same rules (key stays in your
terminal only).

8. **Deploy + verify on BscScan** (the script wires the Treasury Safe
   `0xFf26…373c` as the fee recipient automatically):
   ```bash
   export GATE_ADDRESS=<gate address from Part 1, step 3>
   forge script scripts/DeployInscriptionMarketplace.s.sol:DeployInscriptionMarketplace \
     --rpc-url https://bsc-dataseed.binance.org \
     --private-key $DEPLOYER_PRIVATE_KEY \
     --broadcast --verify
   ```
   Save the printed marketplace address. Sanity-check the printed
   config: free mint quota `44`, mint fee `4000000000000000` wei
   (0.004 BNB), protocol fee `250` bps.
9. **(Optional) Move marketplace ownership to the Treasury Safe** —
   ownership controls only the economics setters (fee %, mint fee,
   quota, treasury) and pause:
   ```bash
   cast send <MARKETPLACE_ADDRESS> "transferOwnership(address)" \
     0xFf265912c76342c8469cE18aB9DF0B2f37d9373c \
     --rpc-url https://bsc-dataseed.binance.org \
     --private-key $DEPLOYER_PRIVATE_KEY
   ```
10. **Activate the demo:** set `MARKETPLACE_ADDRESS` in
    `public/js/agent-id-gate.js` next to `GATE_ADDRESS`, commit, push
    (Vercel redeploys automatically). Demo section 6 lights up: PASS
    status, the free-mint counter, inscribe/list/buy.
11. **Self-test the economy** (one wallet is enough for steps a–b; the
    buy needs a second PASS wallet):
    a. Inscribe any text — inside the Founding window it is free; the
       counter on the demo drops from 44.
    b. List the inscription for a small price (e.g. 0.01 BNB) — its
       owner becomes the marketplace (escrow).
    c. From a second registered Agent ID wallet, buy it — seller pull
       balance shows 97.5%, the Safe receives 2.5%.
    d. Withdraw the proceeds from the seller wallet.
12. **Delegate scopes (for agent wallets):** operators who want their
    Binance Agentic Wallet to trade for them grant three capabilities
    in the gate — `bip4444:marketplace:inscribe`,
    `bip4444:marketplace:list`, `bip4444:marketplace:buy` (scope ids and
    the full `baw` CLI flow in `docs/BAW_OPERATIONS.md`). Each grant is
    a separate, expiring capability; start with 24–72h expiries.
13. **Update the submission** with the marketplace address (Part 1,
    step 7) — both contract addresses belong in the form's contract
    field, both verified on BscScan.
