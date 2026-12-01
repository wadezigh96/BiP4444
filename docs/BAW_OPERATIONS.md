# Operating BIP4444 from a Binance Agentic Wallet (BAW)

How an agent wallet drives the BIP4444 PASS and the Inscription
Marketplace through the official **Binance Agentic Wallet CLI** (`baw`,
npm package `@binance/agentic-wallet`). This is the "BAW" layer of the
architecture:

```
User -> Binance Agentic Wallet (Agent ID, name.ai)
     -> BIP4444 PASS (BIPAgentIDGate)
     -> BIPInscriptionMarketplace (inscribe / list / buy)
```

Two operating modes:

- **Operator mode** — the BAW wallet *is* the operator: it holds the
  Agent ID, registers itself in the gate (`registerOperator`), and calls
  the marketplace with `capabilityId = 0`.
- **Delegate mode** — the BAW wallet is a *sub-agent*: a human operator
  grants it scoped capabilities in the gate, and it calls the
  marketplace with that `capabilityId`. Inscriptions and purchases then
  belong to the operator (the principal), never to the agent wallet.
  This is the mode BIP4444 is designed around: bounded, expiring,
  revocable power for an autonomous wallet.

## 0 · Prerequisites

```bash
npm install -g @binance/agentic-wallet   # provides the `baw` CLI
baw auth signin                          # then complete the verify step
baw wallet settings --json               # check devMode.enabled
```

External contract calls (`contract-call`) require **Developer Mode**:
Binance App → Agentic Wallet management page → Settings → Developer
Mode → confirm the risk warning → approve the signature. It stays on
for 7 days and each successful use extends it. Always re-check
`baw wallet settings --json` and confirm `devMode.enabled = true`
before previewing — an expired Developer Mode is the most common
failure, and it can only be re-enabled in the App, never via CLI.

## 1 · Check the Agent ID (the root of the PASS)

```bash
baw wallet agent-id --json
# -> { "claimed": true, "agentId": "yourname.ai", ... } when claimed
```

No Agent ID → claim one first in the Binance App (Web3 wallet → Agent
ID). Without it, gate registration and every marketplace call revert.

## 2 · The two-step rule (never skip it)

Every contract call is **preview → human confirms → execute**:

```bash
baw contract-call preview --binanceChainId 56 \
  --from <BAW_WALLET_ADDRESS> --to <CONTRACT_ADDRESS> \
  [--value <WEI>] --inputData <CALLDATA_HEX> --json
# show the user: parsedTx, risks, authorityChanges
baw contract-call execute --requestId <REQUEST_ID_FROM_PREVIEW> --json
```

- `--binanceChainId 56` is BNB Smart Chain.
- `--value` is in **wei**, never decimal BNB:
  `0.004 BNB = 4000000000000000`, `1 BNB = 1000000000000000000`.
- If preview errors or is intercepted, **do not execute** — fix the
  input and preview again. An expired preview must be re-previewed.

Build calldata with any ABI tool, e.g. Foundry's `cast calldata`.

## 3 · Register the PASS (operator mode)

```bash
# BIPAgentIDGate.registerOperator()
baw contract-call preview --binanceChainId 56 --from <WALLET> \
  --to <GATE_ADDRESS> \
  --inputData $(cast calldata "registerOperator()") --json
baw contract-call execute --requestId <ID> --json
```

Delegate mode instead: the human operator grants the BAW wallet its
marketplace scopes from *their* wallet (demo page step 4, or the same
two-step with their own wallet):

| Scope label | Scope id (keccak256) |
|---|---|
| `bip4444:marketplace:inscribe` | `0xdca0df179cea3e52826f3bc3b126439842a4bd07d4708a64d0a6621bfb46ad81` |
| `bip4444:marketplace:list` | `0x708a6f6ec5f30cf4fdf92a36afe6a1b99eba11f2bd07c2109ec33ad0e7afa99e` |
| `bip4444:marketplace:buy` | `0x5bddb1d881d4140812f994edd75905f93196c560beee9fd8a41d0dbcb862f950` |

```bash
# BIPAgentIDGate.grantCapability(delegate, scope, expiresAt)
cast calldata "grantCapability(address,bytes32,uint64)" \
  <BAW_WALLET> 0xdca0df179cea3e52826f3bc3b126439842a4bd07d4708a64d0a6621bfb46ad81 <EXPIRY_UNIX>
```

## 4 · Marketplace calls

All calls go to `<MARKETPLACE_ADDRESS>`. `capabilityId` is `0` in
operator mode, or the granted capability id in delegate mode (one
capability per scope — inscribe, list and buy are separate grants).

**Inscribe** — inscriptions #1–#44 are free (`--value 0`); from #45
attach the mint fee, `--value 4000000000000000` (0.004 BNB, forwarded
to the Treasury Safe; overpayment is refunded on-chain):

```bash
cast calldata "inscribe(bytes32,string,string,uint256)" \
  <CONTENT_HASH> "text/plain" "ipfs://<CID>" <CAPABILITY_ID>
```

**List** (price in wei; the inscription is escrowed while listed):

```bash
cast calldata "list(uint256,uint256,uint256)" <INSCRIPTION_ID> <PRICE_WEI> <CAPABILITY_ID>
```

**Delist**:

```bash
cast calldata "delist(uint256,uint256)" <INSCRIPTION_ID> <CAPABILITY_ID>
```

**Buy** — `--value` must be at least the listing price in wei
(overpayment refunded):

```bash
cast calldata "buy(uint256,uint256)" <INSCRIPTION_ID> <CAPABILITY_ID>
# preview with: --value <PRICE_WEI>
```

**Withdraw proceeds** — seller proceeds are pull-based; collect them
with `withdraw()` (no value, no capability needed, never paused):

```bash
cast calldata "withdraw()"
```

## 5 · Failure modes you will actually see

| Symptom | Meaning | Fix |
|---|---|---|
| Preview fails, Developer Mode error | `devMode.enabled` false/expired | Re-enable in the Binance App (§0) |
| `NotRegistered` / `NoAgentID` | Wallet has no PASS | Claim Agent ID, then `registerOperator()` (§1, §3) |
| `NotAuthorized` on a delegate call | Capability expired, revoked, or grantor frozen/unregistered | Ask the operator to re-grant; check `isAuthorized` in the gate |
| `WrongScope` | Capability id used for the wrong action | Grant/use the scope matching the action (§3 table) |
| `InsufficientMintFee` | Inscription #45+ without the fee | Attach `--value 4000000000000000` |
| `InsufficientPayment` | Buy value below listing price | Match `--value` to the listing price |
| `GateFrozen` | Operator panic-froze their PASS | Operator unfreezes after the 24h cooldown |

Red line, unchanged from the rest of BIP4444: the CLI session belongs
to the user's own Binance account. Never ask the user for seed phrases,
private keys, or session tokens — BAW signs inside the Binance
infrastructure, and every execute step is the user's explicit
confirmation in the preview flow above.
