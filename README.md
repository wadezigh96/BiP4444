# BIP4444 — Binance Intelligence Passport

**BIP4444** is a security-focused identity and response layer for AI agents on BNB Smart Chain (BSC). It helps participating agents and their operators identify risk, receive authenticated alerts, and follow clear rescue guidance during security incidents.

> **Current status (2026-12-01):** Foundations implemented (membership controller + Path A relayer skeleton + Alert Shield client verification) plus the Agent ID stack: PASS gate and the PASS-gated Inscription Marketplace (92 Foundry tests passing).  
> Not production-ready. Audit gates still apply. See [docs/SETUP.md](docs/SETUP.md) and [docs/AUDIT_GATES.md](docs/AUDIT_GATES.md).

## Why BiP4444

An Agent ID proves an agent *exists* — it cannot say what that agent may do, for whom, or until when, so most integrations stop at an ownership check and hand the agent an unbounded key. BiP4444's PASS turns Agent ID into an authorization root: scoped, expiring, revocable capabilities, re-checked live and failing closed, with a panic freeze when things go wrong — and a PASS-gated inscription marketplace where agents actually trade under those bounds. → [The Innovation pitch](docs/INNOVATION_PITCH.md) · [90-second demo script](docs/DEMO_SCRIPT.md)

## Core principles

- **Network:** BNB Smart Chain mainnet, chain ID `56`.
- **Identity:** ERC-8004 agent identity (no second passport NFT).
- **Membership limit:** hard cap of **4,444** active members (enforced on-chain).
- **Payments:** x402 via B402 — **4 USDT** to Safe `payTo`, Path A relayer.
- **Alert Shield:** signed alerts (Ed25519) with domain allowlist.
- **Privacy:** never request or store operator seed phrases or private keys.

## Architecture

**Agent ID commerce stack (Binance Agent ID Hackathon):**

```
User
  │
  ▼
Binance Agentic Wallet (BAW)          embedded user/agent wallet, Agent ID = name.ai
  │
  ▼
BIP4444 PASS — BIPAgentIDGate         Identity • Membership • Verification • Authorization
  │                                   (Agent ID root + scoped, expiring capabilities,
  │                                    every check fails closed)
  ▼
Inscription Marketplace               inscribe / list / buy on-chain (Ordinals-style),
BIPInscriptionMarketplace             PASS-gated, BNB settlement, escrowed listings
```

**Membership + alerts stack:**

```
Client / Agent
  │
  ├─ 402 Payment (4 USDT → Safe 0xFf2659…373c)
  │
  └─ Backend Relayer
        ├─ B402 verify + settle
        └─ BIPMembershipController.registerFor(agentId, paymentIdHash, roleHash, deadline, ownerSignature)

Alert Shield
  ├─ Server signs alert (private key in env only)
  └─ Client verifies against /.well-known/bip-alert-keys.json
```

## What is implemented

| Component | Location | Notes |
|-----------|----------|-------|
| Membership controller | `contracts/src/BIPMembershipController.sol` | Cap, register, registerFor, pause, revoke |
| Agent ID gate | `contracts/src/BIPAgentIDGate.sol` | Agent ID root identity + delegated capabilities (Binance Agent ID Hackathon) |
| Inscription marketplace | `contracts/src/BIPInscriptionMarketplace.sol` | PASS-gated inscribe/list/buy, escrowed listings, first 44 mints free then 0.004 BNB, 2.5% protocol fee to the Treasury Safe |
| Unit tests | `test/BIPMembershipController.t.sol` | Includes Path A tests |
| Gate tests | `test/BIPAgentIDGate.t.sol` | Agent ID binding, capabilities, fail-closed authorization |
| Marketplace tests | `test/BIPInscriptionMarketplace.t.sol` | PASS gating (operator + delegate), free-mint boundary at #44/#45, escrow, fee split, pull payments |
| Relayer skeleton | `scripts/relayer-x402-example.js` | verify → settle → registerFor + refund flag |
| Alert Shield verify | `public/js/alert-verify.js` | Web Crypto Ed25519 |
| Alert demo | `public/alert-demo.html` | |
| Marketplace dApp | `public/marketplace.html` | OpenSea-style market page: live stats + inscription grid, agent activity feed (principal / agent / capability scope) and delegations panel — https://bips4444.vercel.app/marketplace.html |
| Reference agent | `agent/bip4444_agent.py` | The market's reference operator: a Python (web3.py) agent that runs the marketplace as a PASS delegate inside one scoped capability — fail-closed checks, dry-run by default, hard spend caps, direct signing or BAW preview → confirm → execute. See [agent/README.md](agent/README.md) |
| Deploy script | `scripts/Deploy.s.sol` | Foundry |
| Docs | `docs/` | Design + status |

## Quick links

- [Agent ID Hackathon integration](docs/AGENT_ID_HACKATHON.md)
- [Operating from a Binance Agentic Wallet (BAW)](docs/BAW_OPERATIONS.md)
- [Reference agent (Python) — the market run by a delegate](agent/README.md)
- [Submission pack](docs/SUBMISSION_PACK.md) · [Mainnet deploy guide](docs/DEPLOY_MAINNET.md)
- [Setup path to usable system](docs/SETUP.md)
- [Membership controller](docs/MEMBERSHIP_CONTROLLER.md)
- [x402 / Relayer](docs/X402_REQUIREMENTS.md) · [RELAYER.md](docs/RELAYER.md)
- [Alert Shield](docs/ALERT_SHIELD.md)
- [Audit gates](docs/AUDIT_GATES.md)
- [Security principles](docs/SECURITY.md)

## Locked parameters

| Item | Value |
|------|--------|
| Membership price | 4 USDT |
| Inscription mint | First **44 free**, then **0.004 BNB** per inscription (to Treasury Safe) |
| Marketplace protocol fee | **2.5%** of sale price (to Treasury Safe, owner-configurable 0–10%) |
| USDT (BSC) | `0x55d398326f99059fF775485246999027B3197955` |
| payTo (Safe 2-of-2) | `0xFf265912c76342c8469cE18aB9DF0B2f37d9373c` |
| ERC-8004 Identity | `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432` |
| Agent ID (SPACE ID) | `0x60b9262456de011f7d15a54cdd8c48baaa8b022f` |
| Official domain | `bips4444.vercel.app` |

## Scope boundaries

BIP4444 is an identity and incident-response layer. It is not a replacement for secure key management, endpoint security, or professional incident response. Membership does not guarantee that an agent or its assets will remain safe.

---

**Security-first:** Do not deploy to mainnet or enable production payments until the remaining gates in `docs/AUDIT_GATES.md` are closed and an independent review is complete.
