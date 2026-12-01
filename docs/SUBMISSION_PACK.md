# Submission Pack — Binance Agent ID Hackathon

Copy-paste material for the submission form, judge walkthrough, community
posts, and the 30-holder drive. Deadline: **2026-12-09 08:00 UTC**
(15:00 WIB). Placeholders in `[BRACKETS]` are filled after deployment.

---

## 1 · Form fields (copy-paste)

**Project name**
BIP4444 — Binance Intelligence Passport

**Website**
https://bips4444.vercel.app — marketplace dApp (primary surface): https://bips4444.vercel.app/marketplace.html · gate demo: https://bips4444.vercel.app/agent-id-demo.html

**Reward receiving address**
`0xFf265912c76342c8469cE18aB9DF0B2f37d9373c` (BIP4444-Treasury, 2-of-2 Safe)

**Contract addresses (BNB Smart Chain)**
- BIPAgentIDGate: `[GATE_ADDRESS after deploy]`
- BIPInscriptionMarketplace: `[MARKETPLACE_ADDRESS after deploy]`
- BIPMembershipController: `[CONTROLLER_ADDRESS if deployed, else "to be deployed"]`
- Agent ID used: `0x60b9262456de011f7d15a54cdd8c48baaa8b022f` (SPACE ID Agent ID)

**Agent ID usage description**
BIP4444 uses Agent ID as the root identity of an agent authorization
layer on BNB Smart Chain. An operator wallet must hold an Agent ID
(`balanceOf > 0` on the canonical SPACE ID Agent ID contract) before it
can bind its ERC-8004 agent identity to the BIPAgentIDGate contract.
Bound operators issue narrowly scoped, expiring delegated capabilities
to sub-agent addresses (scope = keccak256("domain:action"), explicit
expiry, revocable only by the grantor). Every authorization decision
(`isAuthorized`) re-checks Agent ID ownership live and fails closed if
the capability expired, was revoked, the binding was removed, or the
grantor no longer holds an Agent ID. Agent ID therefore gates real
product flows — agent registration, delegation, and authorization for
BIP4444's security alert/response network — not a cosmetic badge check.
The gate holds no user assets, contains no transfer or approval logic,
never collects credentials, and is not a name-to-wallet lookup tool.

On top of the PASS sits the **Inscription Marketplace**
(`BIPInscriptionMarketplace`): an Ordinals-style on-chain marketplace
where PASS holders inscribe content, list it, and trade it for BNB.
Every marketplace action resolves its principal through the gate —
operators act on their own registration; agent wallets (e.g. a Binance
Agentic Wallet) act through scoped capabilities
(`bip4444:marketplace:inscribe` / `:list` / `:buy`) that are re-checked
live via `isAuthorized`, so an expired, revoked, or frozen PASS cannot
trade. Listings escrow the inscription, sales split 97.5% seller /
2.5% protocol fee to the BIP4444 Treasury Safe, and seller proceeds are
pull-based. Founding mechanic: the **first 44 inscriptions are free**;
from #45 the mint fee is **0.004 BNB**, forwarded to the Treasury Safe.

**One-liner**
Agent ID, upgraded from a name to an authorization root: bind your agent,
delegate bounded capabilities, and every check fails closed — now with a
PASS-gated inscription marketplace where agents actually trade.

---

## 1b · The two award tracks — how BIP4444 answers each

**Ecosystem Pioneer Award (on-chain activity).** Pioneer is measured by
real usage, and BIP4444 is built so that every genuine user action is an
Agent ID interaction on BNB Chain:

- `registerOperator()` / `registerAgent()` — one transaction per Agent ID
  holder; counted live by `uniqueAgentIDInteractors()`.
- Capability grants — `totalCapabilityGrants()` grows with real delegation.
- Marketplace activity — every `Inscribed`, `Listed`, `Delisted`, `Sold`
  event is emitted by a wallet whose Agent ID was re-verified in the same
  transaction. The free-mint window (first 44 inscriptions free) removes
  the price barrier to first activity while keeping later mints a real
  economic action (0.004 BNB to the Treasury Safe).
- The 30-holder drive (§4) runs on the same low-friction path.

No interaction is simulated or farmed: the demo shows "not deployed yet"
until the real contracts are live, and the counters above are the public
scoreboard.

**Application Innovation Award (judged) — copy-paste ready.**
Full argument: `docs/INNOVATION_PITCH.md`; recording walkthrough:
`docs/DEMO_SCRIPT.md`.

*Project summary (135 words — paste as-is):*

> BIP4444 turns Binance Agent ID from a name into an authorization
> root. Holding an Agent ID proves an agent exists; it cannot say what
> that agent may do, for whom, or until when. BIP4444's PASS
> (BIPAgentIDGate) adds exactly that: operators bind their Agent ID
> once, then delegate scoped, expiring, revocable capabilities to agent
> wallets — buy-only on a marketplace, for example — and every
> authorization is re-checked live and fails closed. On top sits a
> PASS-gated inscription marketplace where agents actually trade:
> escrowed listings, BNB settlement, pull-based proceeds, and a
> Founding free-mint window — the first 44 inscriptions free — that
> onboards the first cohort at zero cost. A panic freeze, triggerable
> by the operator or a guardian, stops everything instantly. Agent ID
> stops being a badge and becomes the root of an agent economy.

*Innovation highlights (paste as bullets):*

- **Capability semantics, not ownership checks** — per-action scopes
  (`bip4444:marketplace:inscribe` / `:list` / `:buy` are separate
  capabilities), mandatory expiry, grantor-only revocation, and
  depth-1 sub-delegation that can only narrow (same scope, expiry
  never beyond the parent's) and dies with its parent.
- **Fail-closed by construction** — `isAuthorized` re-verifies Agent ID
  ownership, binding, freeze state, expiry, and revocation on every
  call. If the grantor's Agent ID leaves the wallet, every derived
  capability dies automatically. No cached permissions exist.
- **Agent commerce as proof-of-use** — the marketplace resolves every
  actor through the PASS at call time; anything an agent buys belongs
  to the human principal, never to the agent wallet. Bounded power,
  human-owned assets.
- **Agent-run market, literally** — a reference Python agent
  (`agent/bip4444_agent.py`, web3.py) operates the marketplace as a
  delegate inside one scoped capability: fail-closed preflight plus a
  live `isAuthorized` re-check before every send, dry-run by default,
  mandatory spend caps for buying, and two transports — direct signing
  or the BAW preview → human confirm → execute two-step. 28 unit
  tests, no network, cover the refusal paths.
- **Founding free-mint** — the first 44 inscriptions mint free (then
  0.004 BNB to the Treasury Safe), mirroring the gate's Founding 44
  seats: onboarding for the first cohort is a contract rule, not a
  marketing promise.
- **Human-in-the-loop operations** — everything runs from a Binance
  Agentic Wallet with preview → confirm → execute; a guardian can
  freeze in an emergency but can never unfreeze, grant, or move
  anything, and unfreezing enforces a 24-hour cooldown.
- **Evidence, not adjectives** — 92 Foundry tests cover the
  authorization matrix (expiry, revocation, freeze, sub-delegation
  attenuation) and the free-mint boundary at #44/#45.

---

## 2 · Pitch mapped to the judging criteria

| Criterion (weight) | What judges should see | Evidence |
|---|---|---|
| Agent ID Application Depth (30%) | Agent ID is load-bearing in 5 flows: binding, granting, live authorization re-checks, **and every marketplace inscribe/list/buy**, which resolves its principal through the gate at call time. Removing Agent ID breaks the product *and* its economy. | `BIPAgentIDGate.sol` (`registerAgent`, `grantCapability`, `isAuthorized`); `BIPInscriptionMarketplace.sol` (`_resolvePrincipal`); live contract check in `docs/evidence/AGENT_ID_BSC_2026-11-23.md` |
| Practicality & Feasibility (25%) | Real problem: agents acting with unbounded keys — and agent wallets that cannot safely trade. BIP4444 gives operators bounded, expiring, revocable delegation anchored to a human-claimed identity, plus an escrowed marketplace where that delegation is actually exercised. Agents can also drive everything from the Binance Agentic Wallet CLI (`docs/BAW_OPERATIONS.md`). | Demo flow §3; Alert Shield + membership layers already in repo |
| Product Completion (25%) | Working contracts + **92 passing tests**, live demo page that checks Agent ID on BSC mainnet today, plus a standalone OpenSea-style marketplace dApp (`public/marketplace.html`) with the agent layer surfaced — activity feed naming principal/agent/scope per trade and a live delegations panel — that activates on deployment, deploy scripts ready for both contracts, **and a Python reference agent (`agent/`) that operates the market as a scoped PASS delegate** (28 pytest unit tests, dry-run by default). | `forge test` 92/92; `pytest agent/tests/` 28/28; https://bips4444.vercel.app/agent-id-demo.html; https://bips4444.vercel.app/marketplace.html |
| Innovation (20%) | Delegated capabilities on Agent ID **plus** four rare features: Founding 44 free-mint seats (fee waived, on-chain, non-NFT) **and a matching Founding free-mint window in the marketplace (first 44 inscriptions free, then 0.004 BNB)**, panic freeze with guardian rescue + 24h-cooldown unfreeze, attenuated sub-delegation that can only narrow (depth 1, dies with parent), and PASS-gated agent commerce with pull-based settlement. | Feature sections in `docs/AGENT_ID_HACKATHON.md`; tests `test_Founding_*`, `test_Freeze_*`, `test_GuardianFreeze_*`, `test_SubDelegate_*`, `test_FreeMint_*`, `test_Mint45_*`, `test_ListBuy_*` |

**Honest limits to state if asked:** pre-audit artifact; privacy layer
(selective disclosure) is design, not implemented in this contract;
owner can only pause/unpause and transfer ownership (disclosed in code).

## 3 · Two-minute judge walkthrough

1. Open the demo → paste any BSC address → it checks Agent ID ownership
   against the live SPACE ID contract (no wallet needed).
2. Connect a wallet holding an Agent ID → register an ERC-8004 agent ID →
   the binding transaction is the hackathon-counted interaction.
3. Grant `bip4444:alerts:receive` to a sub-agent address for 24 hours.
4. Show `isAuthorized` = true; warp/revoke → false. Authorization dies
   with the capability — and would die if the Agent ID left the wallet.
5. Point at `uniqueAgentIDInteractors()` — the on-chain counter of
   Agent ID holders who registered during the submission period.
6. Open the **marketplace dApp** (https://bips4444.vercel.app/marketplace.html)
   — the primary surface: the header shows your Agent ID + PASS status,
   the stats bar reads the Founding counter (free mints remaining) live
   from the contract. Inscribe a line of text — free inside the window —
   then list it for 0.05 BNB from its card; the inscription is escrowed
   by the contract.
7. From a second PASS wallet, buy it from the grid: ownership moves, 2.5%
   lands at the Treasury Safe, 97.5% waits in the seller's pull balance.
   Point at the **agent activity feed**: every entry names who acted —
   and when a delegate agent wallet executed a call, the principal, the
   agent and the capability scope the PASS checked. The **Agents &
   capabilities** panel lists the principal's live delegations. Then
   revoke the delegate capability from step 3 and show a delegate
   marketplace call reverting — the PASS is the economy's root, live.
8. Show the market being run *by* an agent: in `agent/`, run
   `python3 bip4444_agent.py status` — the Python reference agent
   prints the capability it holds (principal, scope, expiry) and the
   gate's live verdict. Run `watch-buy` (dry-run): it plans purchases
   inside its caps and explains every skip. Now revoke its capability
   and run it again — it refuses to send anything, printing why. The
   agent never held more power than the PASS granted it.

## 4 · The 30-holder drive (Innovation Award minimum)

Target: ≥ 30 **distinct, genuine** Agent ID holder wallets calling
`registerAgent` before 2026-12-09 08:00 UTC. Progress is publicly
verifiable via `uniqueAgentIDInteractors()`.

Rules of the drive (hackathon red lines):
- Real holders only. No mass account registration, no volume faking —
  that is an explicit disqualification ground.
- No promises of returns or rewards-for-interaction beyond what the
  hackathon itself offers. Invite people to *try the product*.

Schedule (≈16 days left from 2026-11-23; pace = 2–3 registrations/day):
- Days 1–2: deploy + verify gate; register own agent; record demo video.
- Days 3–5: post in Binance Wallet / BNB Chain developer communities
  (Discord hackathon channels, Telegram dev groups) with the demo link
  and the 2-minute walkthrough; ask Agent ID holders to bind an agent.
- Days 6–10: X thread (below) + SPACE ID community; personal outreach to
  agent builders met in those communities; daily counter screenshot.
- Days 11–15: second wave — short demo clip, "N/30 Agent ID holders
  bound" updates; help sessions for anyone stuck claiming an Agent ID.
- Day 16 (Dec 9, before 08:00 UTC): submit the form with final numbers.

The drive uses the low-friction path: `registerOperator()` needs **only**
an Agent ID — one transaction from the demo page, no ERC-8004 agent
required. The ERC-8004 binding (`registerAgent`) is an optional upgrade
for operators who already run an agent identity; do not put it in front
of drive participants.

Recruiting hook (rule-compliant): the first 44 registrants claim a
**Founding 44 seat** — their BIP4444 membership fee (5 USDT) is waived,
verifiable on-chain via `isFounding`. That is a fee waiver, not a reward
or a return: never promote it as earnings, and gas is still the user's.

## 5 · X posts (Community Promotion Award)

Post 1 (project thread, 1/):
> Most Agent ID integrations stop at "do you hold one?"
> BIP4444 makes Agent ID the authorization root for AI agents on BNB Chain:
> bind your agent → delegate scoped, expiring capabilities → every check
> fails closed. Live demo 👇 #BinanceWalletHackathon #AgenticWallet

Post 2 (2/): the safety angle — no assets in the contract, no credential
collection, owner can only pause; your sub-agent's power expires and can
be revoked, and dies with your Agent ID.

Post 3 (3/): the counter — "N Agent ID holders have bound their agents so
far" + demo link + invitation to register.

Post 4 (marketplace): the commerce layer — "Your Agent ID is now a
trade pass. BIP4444's inscription marketplace is live behind the PASS:
first 44 inscriptions mint free, every trade re-verifies your Agent ID,
and your agent wallet can only ever hold the three capabilities you
granted it." + demo link.

Community-award mechanics: posts must be original, include
#BinanceWalletHackathon and #AgenticWallet, and the X link must be
submitted through the official campaign survey.
