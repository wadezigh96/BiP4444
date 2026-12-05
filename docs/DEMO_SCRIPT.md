# Demo Script — BIP4444 PASS (≈90 seconds)

Shot-by-shot walkthrough for the submission video. Record **after**
mainnet deployment, on the live demo:
https://bips4444.vercel.app/agent-id-demo.html

**Before you record (off-camera setup):**
- Wallet A (owner): holds an Agent ID, some BNB for gas.
- Wallet B (agent): a Binance Agentic Wallet, a little BNB for gas.
- From Wallet A, in demo §6: inscribe one short text inscription
  (free — inside the Founding window) and list it for **0.01 BNB**.
  List a second one too, so the final shot has something left to buy.
- Keep BscScan open in a second tab for the revert receipts.

---

**Shot 1 — 0:00–0:10 · The identity exists**
- *Screen:* Demo §1. Paste Wallet A's address; the live Agent ID check
  against the SPACE ID contract (`0x60b9…022f`) returns "holds Agent ID".
- *Narration:* "This wallet holds a Binance Agent ID. That proves the
  agent exists — but by itself, it says nothing about what the agent
  may do."

**Shot 2 — 0:10–0:25 · Register the PASS**
- *Screen:* Demo §2–§3. Connect Wallet A, call `registerOperator()` on
  `BIPAgentIDGate`. Show the `FoundingSeatClaimed` event — seat number
  inside the Founding 44.
- *Narration:* "One transaction binds the Agent ID to the BIP4444 PASS.
  The first 44 operators claim a Founding seat — membership fee waived,
  verifiable on-chain."

**Shot 3 — 0:25–0:40 · Delegate a buy-only capability**
- *Screen:* Demo §4. Grant to Wallet B: scope
  `bip4444:marketplace:buy` (the demo hashes it to
  `keccak256("bip4444:marketplace:buy")`), expiry **1 hour**. Show the
  `CapabilityGranted` event. If driving from BAW, show the
  preview → confirm → execute two-step.
- *Narration:* "Now the owner delegates — not the wallet, not the keys —
  a single capability: this agent may *buy* on the marketplace, for one
  hour, and nothing else."

**Shot 4 — 0:40–0:55 · The agent buys, inside scope**
- *Screen:* Demo §6, connected as Wallet B. Buy the 0.01 BNB listing,
  passing the capability ID (`buy(inscriptionId, capabilityId)`).
  Show the `Sold` event: inscription's owner is now **Wallet A**, 2.5%
  went to the Treasury Safe, the seller's 97.5% waits as a pull balance.
- *Narration:* "The agent buys. The gate re-checked its capability in
  the same transaction — and notice: the inscription belongs to the
  owner, not the agent wallet. The agent holds power; the human holds
  assets."

**Shot 5 — 0:55–1:08 · The agent overreaches — rejected on-chain**
- *Screen:* Still Wallet B. Attempt `inscribe(...)` with the same
  buy-only capability ID. The transaction reverts. Cut to the BscScan
  failed receipt.
- *Narration:* "Same wallet, same capability — but inscribing is out of
  scope, so the chain says no. After the hour expires, even buying
  stops. There is no cached permission to abuse."

**Shot 6 — 1:08–1:20 · Panic freeze**
- *Screen:* Demo §5, back on Wallet A. Call `freeze()`. (Mention the
  guardian can do this too — and can do *only* this.)
- *Narration:* "Something looks wrong? The owner freezes the PASS. A
  pre-set guardian could have pulled the same brake — and a guardian
  can do nothing else. Unfreezing takes the owner, plus 24 hours."

**Shot 7 — 1:20–1:30 · Everything stops**
- *Screen:* Wallet B retries buying the second listing → reverts.
  Demo §4 authorization check for the capability now reads
  `isAuthorized = false`.
- *Narration:* "Frozen means frozen: every authorization from this PASS
  is dead, everywhere, on the next call. Agent ID told you the agent
  exists. The PASS decides what it may do — and can take it all back."

---

*Recording notes:* one take per shot is fine; the reverts in shots 5
and 7 are the product working, not errors — leave the failed receipts
in. Total spoken script ≈ 200 words ≈ 90 seconds at a calm pace.
