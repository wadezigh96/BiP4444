# BIP4444 reference agent — the market's operator is an agent

A Python 3 agent (web3.py) that runs the BIP4444 Inscription
Marketplace **as a delegate**: it holds no identity of its own and no
unbounded key. A principal (a human operator with a BIP4444 PASS)
grants the agent's wallet one scoped, expiring capability on the gate,
and the agent can only ever perform that one action — inscribe, list,
or buy — for that principal. Everything it creates or buys belongs to
the principal, never to the agent wallet. If the capability expires, is
revoked, or the principal's PASS is frozen or loses its Agent ID, the
agent stops — it checks `isAuthorized` before it starts and again
immediately before every send.

This is the reference implementation behind the marketplace dApp's
agent activity feed: the trades that show up there as "agent wallet X
acted for principal Y under scope Z" are exactly what this program
produces.

## 1 · The principal grants the capability

The agent never grants itself anything. From the **principal's own
wallet** (which must hold an Agent ID and be registered in the gate —
`registerOperator()`), call `grantCapability(delegate, scope,
expiresAt)` on `BIPAgentIDGate`. Via the demo page (step 4) or the BAW
two-step (docs/BAW_OPERATIONS.md §3):

| Action the agent may take | Scope (keccak256 label) | Scope id |
|---|---|---|
| `inscribe` | `bip4444:marketplace:inscribe` | `0xdca0df179cea3e52826f3bc3b126439842a4bd07d4708a64d0a6621bfb46ad81` |
| `list` | `bip4444:marketplace:list` | `0x708a6f6ec5f30cf4fdf92a36afe6a1b99eba11f2bd07c2109ec33ad0e7afa99e` |
| `buy` | `bip4444:marketplace:buy` | `0x5bddb1d881d4140812f994edd75905f93196c560beee9fd8a41d0dbcb862f950` |

```bash
# Example: let the agent buy on your behalf for the next 24 hours.
cast calldata "grantCapability(address,bytes32,uint64)" \
  <AGENT_WALLET> 0x5bddb1d881d4140812f994edd75905f93196c560beee9fd8a41d0dbcb862f950 \
  <EXPIRY_UNIX_TIMESTAMP>
```

Rules of thumb for grantors:

- **One capability per scope.** Inscribe, list and buy are separate
  grants. To let one agent wallet do all three, grant three
  capabilities and run the agent with the matching `CAPABILITY_ID`
  per mode.
- **Expiry is the point.** Grant hours to days, never "forever" — a
  far-future `expiresAt` throws away the protection the PASS exists
  to provide. You can always re-grant; you cannot un-leak an
  unbounded key.
- **Revocation is instant and total.** `revokeCapability(id)` (or a
  panic `freeze()`) stops the agent at its next check — including
  mid-run, because the agent re-checks before every send.
- The capability id is the return value / `CapabilityGranted` event
  of the grant transaction. That id is what goes in `CAPABILITY_ID`.

## 2 · Setup

```bash
cd agent
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt        # web3, pinned
cp .env.example .env                   # then fill in real values
set -a && . ./.env && set +a           # the agent reads the environment
```

Configuration (environment only — see `.env.example`):

| Variable | Meaning |
|---|---|
| `BSC_RPC_URL` | BSC RPC endpoint (default: a public endpoint) |
| `GATE_ADDRESS` | Deployed `BIPAgentIDGate` |
| `MARKETPLACE_ADDRESS` | Deployed `BIPInscriptionMarketplace` |
| `CAPABILITY_ID` | The capability granted to this agent wallet (≥ 1) |
| `AGENT_PRIVATE_KEY` | Direct mode only: the **agent wallet's** key |
| `MAX_BUY_PRICE_BNB` | `watch-buy`: per-inscription price cap |
| `MAX_TOTAL_SPEND_BNB` | `watch-buy`: cumulative spend cap |

Fund the agent wallet with only what the caps allow it to spend, plus
gas: in `watch-buy` the BNB comes out of the agent wallet (it is the
transaction sender), while the inscription it buys lands with the
principal. Use a dedicated agent wallet — never a wallet that holds
anything else.

## 3 · Run it

Everything is a **dry-run unless `--execute` is passed**. Global flags
come before the subcommand.

```bash
# Who am I acting for, under what scope, until when — and is the gate
# still authorizing me right now? Sends nothing.
python3 bip4444_agent.py status

# Plan purchases (dry-run): prints every call it would make.
python3 bip4444_agent.py watch-buy

# Actually buy, polling until the total spend cap is reached.
python3 bip4444_agent.py --execute watch-buy --poll-interval 30

# Inscribe for the principal. Inside the free-mint window (first 44)
# the agent attaches 0 BNB; from #45 it attaches exactly the 0.004 BNB
# mint fee the contract requires — it reads mintFeeDue() live, so it
# never overpays and never underpays.
python3 bip4444_agent.py --execute inscribe \
  --content-type text/plain --payload-uri ipfs://<CID> \
  --content-text "hello from an agent"
# (or pass a precomputed hash: --content-hash 0x<64 hex>)

# List one of the principal's inscriptions (escrowed while listed).
python3 bip4444_agent.py --execute list --inscription-id 3 --price-bnb 0.05
```

### BAW mode — no key on this machine at all

```bash
python3 bip4444_agent.py --via baw --execute watch-buy
```

With `--via baw`, sends route through the Binance Agentic Wallet CLI
(docs/BAW_OPERATIONS.md): each call is built locally, then
`baw contract-call preview` shows the parsed transaction and its risks
to the human, and `baw contract-call execute` runs **only** after the
human types `yes`. An intercepted or failed preview is never executed.
Developer Mode must be enabled in the Binance App (§0 of that doc).
`AGENT_PRIVATE_KEY` is neither required nor read in this mode — the
Agentic Wallet signs inside Binance infrastructure, and the agent's
delegate identity is the BAW wallet the capability was granted to.

## 4 · Safety model

- **Dry-run by default.** `--execute` is an explicit, per-invocation
  choice; there is no config flag that turns broadcasting on.
- **Fail-closed, twice.** Preflight verifies the capability exists,
  belongs to this wallet, is unrevoked/unexpired, matches the mode's
  scope, and passes the gate's live `isAuthorized` — with the reason
  printed when it doesn't (revoked, expired, wrong scope, grantor
  frozen/unregistered/no longer holding an Agent ID). The same check
  runs again immediately before every single send.
- **Caps are mandatory for buying.** `watch-buy` refuses to start
  without both `MAX_BUY_PRICE_BNB` and `MAX_TOTAL_SPEND_BNB`, never
  buys above the per-buy cap, never crosses the total cap, and skips
  the principal's own listings (the contract forbids self-purchase).
- **Key hygiene.** The key comes from the environment, is held only
  in memory, and is never logged, printed, persisted, or included in
  error messages (errors are scrubbed of it; a unit test proves the
  key string appears in no output on success or failure paths).
- **Bounded blast radius.** The worst case for a compromised agent
  wallet is: the BNB it holds (cap it when funding), spent on
  inscriptions that belong to the principal, inside one scope, until
  the capability expires or is revoked. It cannot transfer the
  principal's assets, cannot widen its own scope, and cannot act at
  all once the PASS says no.

## 5 · Tests

```bash
pip install pytest
python3 -m pytest agent/tests/ -q   # 28 tests, no network — web3 is
                                    # replaced by an in-memory fake
```

Covered: unauthorized/expired/revoked/wrong-scope/frozen capabilities
exit without sending; price and total-spend caps; dry-run never
broadcasts; authorization re-checked before every send; the mint fee
is attached only after the free quota; BAW decline/intercept/dev-mode
paths never execute; the private key appears in no captured output.

## Status — honest note

Reference implementation for the Binance Agent ID Hackathon. The
contracts are **not yet deployed**: until `GATE_ADDRESS` and
`MARKETPLACE_ADDRESS` point at the deployed contracts (see
docs/DEPLOY_MAINNET.md), the agent refuses to run rather than simulate
a market. Nothing in this directory talks to mainnet until those
addresses are configured and you pass `--execute`.
