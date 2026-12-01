# Innovation Pitch — BIP4444 PASS

**One line:** Agent ID proves an agent *exists*. BIP4444's PASS proves what
that agent is *allowed to do* — and enforces it, on-chain, on every call.

---

## The problem

An Agent ID is an identity: a wallet holds `name.ai`, and a contract can
check `balanceOf > 0`. That answers exactly one question — *does this
agent exist?*

It cannot answer the questions that matter once agents start acting:

- **What** may this agent do — everything, or only one action?
- **For whom** does it act — itself, or a human principal who keeps the assets?
- **Until when** — forever, or until a deadline the principal chose?
- **Who can stop it** — and how fast, when something goes wrong?

In practice, integrations stop at the ownership check and then hand the
agent an unbounded key. Identity without authorization semantics is a
badge, not a security model.

## The PASS answer

`BIPAgentIDGate` turns Agent ID into an **authorization root**:

1. An operator holding an Agent ID binds once (`registerOperator`, or
   `registerAgent` to also bind an ERC-8004 agent identity).
2. The operator **delegates capabilities** to agent wallets: each
   capability is a single scope (`keccak256("domain:action")` — e.g.
   `bip4444:marketplace:buy`), an explicit expiry, and nothing else.
3. Every consumer contract asks `isAuthorized(...)` **at call time**. The
   check re-verifies everything live — capability exists and matches,
   not revoked, not expired, binding active, operator not frozen,
   grantor *still holds the Agent ID* — and **fails closed** on any doubt.
4. Capabilities are **revocable by the grantor at any time**, and can be
   **sub-delegated one level down** — same scope, expiry never beyond the
   parent's, and the child dies the moment the parent does. Delegation
   can only ever narrow, never widen.

The gate itself holds no user assets and contains no transfer or
approval logic. It is pure authorization.

## Proof of use: the marketplace

Authorization layers are easy to claim and hard to demonstrate, so the
PASS gates something real: `BIPInscriptionMarketplace`, an Ordinals-style
marketplace where PASS holders inscribe content, list it, and trade it
for BNB.

- Every action — `inscribe`, `list`, `delist`, `buy` — resolves its
  principal through the gate first. An operator acts on its own
  registration; an agent wallet acts through a scoped capability that is
  re-checked in the same transaction. Expired, revoked, or frozen means
  the trade reverts.
- What an agent buys **belongs to the human principal, never to the
  agent wallet**. The agent holds power; the human holds assets.
- Listings are escrowed by the contract. Sales split **97.5% seller /
  2.5% protocol fee** to the BIP4444 Treasury Safe (2-of-2), and seller
  proceeds are **pull-based** — no counterparty can block a payout.

This is the difference between *authenticated* commerce (we know who you
are) and *authorized* commerce (we know exactly what you may do, and we
checked just now).

## Founding free-mint: onboarding as a contract feature

The first **44 inscriptions mint free**; from #45 the mint fee is
**0.004 BNB**, forwarded to the Treasury Safe. The number is not
arbitrary: it mirrors the gate's **Founding 44 seats** — the first 44
Agent ID operators, whose BIP4444 membership fee is waived, verifiable
on-chain via `isFounding`.

The design intent: the first cohort onboards at zero marginal cost (the
hardest step for any new agent economy), while later activity is a real
economic action from day one. Quota and fee are owner-configurable;
the boundary is enforced by the contract, not by a landing page.

## Operating model: Binance Agentic Wallet

The intended operator is a human with a **Binance Agentic Wallet**
(embedded wallet, Agent ID claimed in the Binance App). Every contract
call runs the BAW two-step — `contract-call preview`, the human reads
and confirms, then `contract-call execute` (`docs/BAW_OPERATIONS.md`).
The agent's power is bounded by capabilities; the human's confirmation
is bounded by preview. Neither side ever handles the other's keys, and
no step ever asks for a seed phrase or credential.

## Security posture

- **Panic freeze:** the operator — or a pre-set **guardian** — can freeze
  the operator's wallet instantly, killing every authorization derived
  from it. The guardian can *only* freeze: never unfreeze, grant,
  revoke, or move anything. Unfreezing requires the operator and a
  **24-hour cooldown**, so a thief holding a hot key cannot thaw a
  freeze inside an incident window.
- **Fail-closed everywhere:** `isAuthorized` returns `false` on any
  inconsistency — there is no cached or assumed permission.
- **Escrow + pull payments** in the marketplace; reentrancy guards on
  every value-moving path (`buy`, `withdraw`).
- **Minimal owner surface:** the marketplace owner can pause, set the
  fee (capped 0–10%), treasury, quota, and mint fee — and nothing else.

## What's genuinely new: PASS vs plain NFT-gating

| | Plain NFT / Agent ID gating | BIP4444 PASS |
|---|---|---|
| Question answered | "Do you hold the token?" | "May this wallet do *this action*, for this principal, *right now*?" |
| Scope | None — all-or-nothing access | Per-action scopes (`inscribe` / `list` / `buy` are separate capabilities) |
| Expiry | None | Every capability carries an explicit expiry |
| Delegation | Move the NFT, or share the key | Grant a capability to a separate agent wallet; assets stay with the principal |
| Sub-delegation | Not possible | Depth 1, attenuated (same scope, shorter-or-equal expiry), dies with the parent |
| Revocation | Only by moving the NFT | Grantor revokes anytime; revocation is honored on the very next call |
| Kill switch | None | Panic freeze by operator or guardian; 24h-cooldown unfreeze |
| Identity loss | NFT moves → access moves, silently | Grantor's Agent ID leaves → every derived capability dies automatically |

## Status, stated plainly

Both contracts are complete and covered by **92 passing Foundry tests**,
including the full authorization matrix (expiry, revocation, freeze,
sub-delegation attenuation) and the free-mint boundary at #44/#45. This
is a pre-audit hackathon artifact: mainnet deployment is the next step
(`docs/DEPLOY_MAINNET.md`), and the live demo says "not deployed yet"
until the real addresses exist — nothing is simulated.

**Next:** [90-second demo script](DEMO_SCRIPT.md) ·
[submission pack](SUBMISSION_PACK.md) ·
[BAW operations](BAW_OPERATIONS.md)
