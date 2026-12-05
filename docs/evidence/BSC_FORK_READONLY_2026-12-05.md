# BSC Fork Read-Only Run — 2026-12-05

Command (read-only; no signing, no transaction broadcast):

```text
BSC_RPC_URL=https://bsc-dataseed.binance.org BIP_REQUIRE_LIVE_FORK=1 \
  forge test --match-contract BIPMembershipForkTest -vvv
```

Result: 1 passed. The fork resolved to chain ID 56, the ERC-8004 identity
registry at `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432` had code, and
`ownerOf(1)` returned a non-zero address for the known sampled agent ID.
