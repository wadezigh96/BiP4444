#!/usr/bin/env python3
"""BIP4444 reference agent — a delegate that runs the inscription market.

This agent operates the BIPInscriptionMarketplace strictly inside ONE
capability granted to it on the BIP4444 PASS gate (BIPAgentIDGate).
It is the reference implementation of the "agent-run market" described
in docs/INNOVATION_PITCH.md: bounded, expiring, revocable power — the
agent can only ever perform the single action its capability's scope
allows, for the grantor (the principal), and every inscription or
purchase it creates belongs to the principal, never to the agent wallet.

Safety model (enforced in code, not just documented):

- FAIL-CLOSED PREFLIGHT — before any action, the agent reads its
  capability from the gate and verifies `isAuthorized` live. Wrong
  scope, expired, revoked, frozen grantor, or a capability granted to
  a different wallet => it prints why and exits, sending nothing.
- RE-CHECK BEFORE EVERY SEND — authorization is verified again
  immediately before each transaction is signed/broadcast.
- DRY-RUN BY DEFAULT — nothing is broadcast unless `--execute` is
  passed. Dry-run prints the exact calls it would make.
- SPEND CAPS — `watch-buy` refuses to run without MAX_BUY_PRICE_BNB
  and MAX_TOTAL_SPEND_BNB, and never exceeds either.
- KEY HYGIENE — the agent's private key is read from the environment
  only (direct mode), is never logged, printed, persisted, or included
  in error messages, and is scrubbed from any error this program emits.
  In BAW mode there is no key at all: the Binance Agentic Wallet signs
  inside Binance infrastructure after a human confirms the preview.

Two transports, one set of checks:

- direct (default) — web3.py signs with AGENT_PRIVATE_KEY.
- `--via baw` — sends route through the `baw` CLI two-step rule
  (preview -> human confirmation -> execute), per docs/BAW_OPERATIONS.md.

Status: reference implementation. The contracts are not deployed yet;
until GATE_ADDRESS / MARKETPLACE_ADDRESS are configured this agent
refuses to run rather than pretending to talk to a market that is not
there. See agent/README.md.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from decimal import Decimal

try:  # web3 is only needed for real chain access; unit tests inject a fake.
    from web3 import Web3
except ImportError:  # pragma: no cover
    Web3 = None

# ---------------------------------------------------------------------------
# Constants — kept byte-identical with the contracts and the demo client.
# ---------------------------------------------------------------------------

BSC_CHAIN_ID = 56
DEFAULT_RPC_URL = "https://bsc-dataseed.binance.org"

# Scope labels: keccak256("domain:action"), the repo-wide convention.
SCOPE_LABELS = {
    "inscribe": "bip4444:marketplace:inscribe",
    "list": "bip4444:marketplace:list",
    "buy": "bip4444:marketplace:buy",
}

# keccak256 of each label. Cross-checked against
# contracts/src/BIPInscriptionMarketplace.sol (SCOPE_* constants) and
# docs/BAW_OPERATIONS.md §3; a unit test re-derives them with web3.
SCOPE_HASHES = {
    "inscribe": "0xdca0df179cea3e52826f3bc3b126439842a4bd07d4708a64d0a6621bfb46ad81",
    "list": "0x708a6f6ec5f30cf4fdf92a36afe6a1b99eba11f2bd07c2109ec33ad0e7afa99e",
    "buy": "0x5bddb1d881d4140812f994edd75905f93196c560beee9fd8a41d0dbcb862f950",
}

_HASH_TO_LABEL = {SCOPE_HASHES[action].lower(): label
                  for action, label in SCOPE_LABELS.items()}


def scope_label(scope_hash: str) -> str | None:
    """Human label for a scope hash, or None if this agent doesn't know it."""
    return _HASH_TO_LABEL.get(str(scope_hash).lower())


# Minimal JSON ABIs — exactly the functions this agent calls, matching
# contracts/src/BIPAgentIDGate.sol and contracts/src/BIPInscriptionMarketplace.sol
# (and the ABI fragments in public/js/agent-id-gate.js).
GATE_ABI = [
    {"name": "capabilityOf", "type": "function", "stateMutability": "view",
     "inputs": [{"name": "capabilityId", "type": "uint256"}],
     "outputs": [{"name": "grantor", "type": "address"},
                 {"name": "delegate", "type": "address"},
                 {"name": "scope", "type": "bytes32"},
                 {"name": "expiresAt", "type": "uint64"},
                 {"name": "revoked", "type": "bool"},
                 {"name": "parentId", "type": "uint256"}]},
    {"name": "isAuthorized", "type": "function", "stateMutability": "view",
     "inputs": [{"name": "grantor", "type": "address"},
                {"name": "delegate", "type": "address"},
                {"name": "scope", "type": "bytes32"},
                {"name": "capabilityId", "type": "uint256"}],
     "outputs": [{"name": "", "type": "bool"}]},
    {"name": "isRegistered", "type": "function", "stateMutability": "view",
     "inputs": [{"name": "wallet", "type": "address"}],
     "outputs": [{"name": "", "type": "bool"}]},
    {"name": "isFrozen", "type": "function", "stateMutability": "view",
     "inputs": [{"name": "operator", "type": "address"}],
     "outputs": [{"name": "", "type": "bool"}]},
    {"name": "hasAgentID", "type": "function", "stateMutability": "view",
     "inputs": [{"name": "wallet", "type": "address"}],
     "outputs": [{"name": "", "type": "bool"}]},
    {"name": "foundingSeatOf", "type": "function", "stateMutability": "view",
     "inputs": [{"name": "wallet", "type": "address"}],
     "outputs": [{"name": "", "type": "uint256"}]},
]

MARKETPLACE_ABI = [
    {"name": "totalInscriptions", "type": "function", "stateMutability": "view",
     "inputs": [], "outputs": [{"name": "", "type": "uint256"}]},
    {"name": "freeMintsRemaining", "type": "function", "stateMutability": "view",
     "inputs": [], "outputs": [{"name": "", "type": "uint256"}]},
    {"name": "mintFeeDue", "type": "function", "stateMutability": "view",
     "inputs": [], "outputs": [{"name": "", "type": "uint256"}]},
    {"name": "listingOf", "type": "function", "stateMutability": "view",
     "inputs": [{"name": "inscriptionId", "type": "uint256"}],
     "outputs": [{"name": "seller", "type": "address"},
                 {"name": "price", "type": "uint256"},
                 {"name": "active", "type": "bool"}]},
    {"name": "inscriptionOf", "type": "function", "stateMutability": "view",
     "inputs": [{"name": "inscriptionId", "type": "uint256"}],
     "outputs": [{"name": "creator", "type": "address"},
                 {"name": "owner", "type": "address"},
                 {"name": "contentHash", "type": "bytes32"},
                 {"name": "contentType", "type": "string"},
                 {"name": "payloadURI", "type": "string"}]},
    {"name": "pendingWithdrawals", "type": "function", "stateMutability": "view",
     "inputs": [{"name": "account", "type": "address"}],
     "outputs": [{"name": "", "type": "uint256"}]},
    {"name": "inscribe", "type": "function", "stateMutability": "payable",
     "inputs": [{"name": "contentHash", "type": "bytes32"},
                {"name": "contentType", "type": "string"},
                {"name": "payloadURI", "type": "string"},
                {"name": "capabilityId", "type": "uint256"}],
     "outputs": [{"name": "inscriptionId", "type": "uint256"}]},
    {"name": "list", "type": "function", "stateMutability": "nonpayable",
     "inputs": [{"name": "inscriptionId", "type": "uint256"},
                {"name": "price", "type": "uint256"},
                {"name": "capabilityId", "type": "uint256"}],
     "outputs": []},
    {"name": "buy", "type": "function", "stateMutability": "payable",
     "inputs": [{"name": "inscriptionId", "type": "uint256"},
                {"name": "capabilityId", "type": "uint256"}],
     "outputs": []},
]

_ADDRESS_RE = re.compile(r"^0x[0-9a-fA-F]{40}$")
_ZERO_ADDRESS = "0x" + "0" * 40


# ---------------------------------------------------------------------------
# Errors, small helpers
# ---------------------------------------------------------------------------

class AgentExit(Exception):
    """A fatal, user-facing problem. The agent stops; nothing is sent."""


def scrub(text: str, secrets) -> str:
    """Remove any secret value from text destined for the terminal."""
    for secret in secrets or ():
        if secret:
            text = text.replace(secret, "[redacted]")
    return text


def bnb_to_wei(text: str) -> int:
    """Parse a human BNB amount ('0.004') into wei, exactly."""
    try:
        amount = Decimal(str(text).strip())
    except Exception:
        raise AgentExit(f"invalid BNB amount: {text!r}")
    if amount.is_nan() or amount.is_infinite() or amount < 0:
        raise AgentExit(f"invalid BNB amount: {text!r}")
    wei = amount.scaleb(18)
    if wei != wei.to_integral_value():
        raise AgentExit(f"BNB amount {text!r} has more than 18 decimal places")
    return int(wei)


def wei_to_bnb(wei: int) -> str:
    return format(Decimal(int(wei)).scaleb(-18).normalize(), "f")


def fmt_ts(unix_seconds: int) -> str:
    return datetime.fromtimestamp(int(unix_seconds), tz=timezone.utc).strftime(
        "%Y-%m-%d %H:%M:%S UTC")


def parse_content_hash(text: str) -> bytes:
    h = str(text).strip().lower()
    if h.startswith("0x"):
        h = h[2:]
    if len(h) != 64 or any(c not in "0123456789abcdef" for c in h):
        raise AgentExit("--content-hash must be a 32-byte hex string (0x...)")
    return bytes.fromhex(h)


# ---------------------------------------------------------------------------
# Configuration — environment only. The private key is never printed:
# it is excluded from repr and from every summary this program emits.
# ---------------------------------------------------------------------------

@dataclass
class Config:
    rpc_url: str
    gate_address: str
    marketplace_address: str
    capability_id: int
    private_key: str | None = field(default=None, repr=False)
    max_buy_price_wei: int | None = None
    max_total_spend_wei: int | None = None
    via: str = "direct"          # "direct" | "baw"
    execute: bool = False        # False = dry-run

    def summary_lines(self) -> list[str]:
        lines = [
            f"transport: {'Binance Agentic Wallet (baw CLI)' if self.via == 'baw' else 'direct (web3.py signing)'}",
            f"mode: {'EXECUTE — transactions will be broadcast' if self.execute else 'DRY-RUN — nothing will be broadcast'}",
            f"gate: {self.gate_address}",
            f"marketplace: {self.marketplace_address}",
            f"capability id: {self.capability_id}",
            f"private key: {'loaded from environment (never printed)' if self.private_key else 'not used in this transport'}",
        ]
        if self.max_buy_price_wei is not None:
            lines.append(f"max buy price: {wei_to_bnb(self.max_buy_price_wei)} BNB per inscription")
        if self.max_total_spend_wei is not None:
            lines.append(f"max total spend: {wei_to_bnb(self.max_total_spend_wei)} BNB")
        return lines


def _address_env(env, name: str) -> str:
    raw = (env.get(name) or "").strip()
    if not raw or raw.lower() == _ZERO_ADDRESS:
        raise AgentExit(
            f"{name} is not configured. The BIP4444 contracts are not deployed "
            "yet — once they are, set the deployed addresses (see "
            "docs/DEPLOY_MAINNET.md). Refusing to run against a market that "
            "is not there.")
    if not _ADDRESS_RE.match(raw):
        raise AgentExit(f"{name} is not a valid address: {raw!r}")
    return raw


def _bnb_env(env, name: str) -> int | None:
    raw = (env.get(name) or "").strip()
    if not raw:
        return None
    try:
        return bnb_to_wei(raw)
    except AgentExit:
        raise AgentExit(f"{name} is not a valid BNB amount: {raw!r}")


def load_config(env, *, via: str = "direct", execute: bool = False) -> Config:
    gate_address = _address_env(env, "GATE_ADDRESS")
    marketplace_address = _address_env(env, "MARKETPLACE_ADDRESS")

    raw_cap = (env.get("CAPABILITY_ID") or "").strip()
    if not raw_cap:
        raise AgentExit(
            "CAPABILITY_ID is not set. This agent is a delegate: a principal "
            "must first grant it a capability on the PASS gate (see "
            "agent/README.md).")
    try:
        capability_id = int(raw_cap, 10)
    except ValueError:
        raise AgentExit(f"CAPABILITY_ID is not an integer: {raw_cap!r}")
    if capability_id < 1:
        raise AgentExit(
            "CAPABILITY_ID must be >= 1. Id 0 is the operator path (acting "
            "as your own principal); this reference agent is a delegate and "
            "only ever acts through a granted capability.")

    private_key = None
    if via == "direct":
        private_key = (env.get("AGENT_PRIVATE_KEY") or "").strip()
        if not private_key:
            raise AgentExit(
                "AGENT_PRIVATE_KEY is not set. Direct mode signs with the "
                "agent wallet's key from the environment (or use --via baw, "
                "where no key exists on this machine).")
        hexpart = private_key[2:] if private_key.lower().startswith("0x") else private_key
        if len(hexpart) != 64 or any(c not in "0123456789abcdefABCDEF" for c in hexpart):
            # Deliberately does not echo any part of the value.
            raise AgentExit("AGENT_PRIVATE_KEY does not look like a 32-byte hex key.")
    # In BAW mode the key is not read at all: BAW signs inside Binance
    # infrastructure, and this process never needs to hold a key.

    return Config(
        rpc_url=(env.get("BSC_RPC_URL") or "").strip() or DEFAULT_RPC_URL,
        gate_address=gate_address,
        marketplace_address=marketplace_address,
        capability_id=capability_id,
        private_key=private_key,
        max_buy_price_wei=_bnb_env(env, "MAX_BUY_PRICE_BNB"),
        max_total_spend_wei=_bnb_env(env, "MAX_TOTAL_SPEND_BNB"),
        via=via,
        execute=execute,
    )


# ---------------------------------------------------------------------------
# Chain data types
# ---------------------------------------------------------------------------

@dataclass
class Capability:
    grantor: str        # the principal — owns everything the agent creates
    delegate: str       # must equal this agent's wallet
    scope: str          # 0x-prefixed lowercase bytes32 hex
    expires_at: int     # unix seconds
    revoked: bool
    parent_id: int      # 0 = root grant; non-zero = sub-delegation


@dataclass
class Listing:
    seller: str
    price_wei: int
    active: bool


@dataclass
class Inscription:
    creator: str
    owner: str
    content_hash: str   # 0x-prefixed hex
    content_type: str
    payload_uri: str


@dataclass
class Intent:
    """One marketplace call the agent wants to make."""
    function: str               # "inscribe" | "list" | "buy"
    args: tuple
    value_wei: int
    description: str            # human-readable; never contains secrets


class Chain:
    """Read/write surface the agent logic depends on.

    The production implementation is Web3Chain below; the unit tests
    inject an in-memory fake, so agent logic is testable with no network.
    """

    @property
    def agent_address(self) -> str:
        raise NotImplementedError

    def capability_of(self, capability_id: int) -> Capability:
        raise NotImplementedError

    def is_authorized(self, grantor: str, delegate: str, scope: str,
                      capability_id: int) -> bool:
        raise NotImplementedError

    def is_registered(self, wallet: str) -> bool:
        raise NotImplementedError

    def is_frozen(self, wallet: str) -> bool:
        raise NotImplementedError

    def has_agent_id(self, wallet: str) -> bool:
        raise NotImplementedError

    def founding_seat_of(self, wallet: str) -> int:
        raise NotImplementedError

    def block_timestamp(self) -> int:
        raise NotImplementedError

    def total_inscriptions(self) -> int:
        raise NotImplementedError

    def free_mints_remaining(self) -> int:
        raise NotImplementedError

    def mint_fee_due(self) -> int:
        raise NotImplementedError

    def listing_of(self, inscription_id: int) -> Listing:
        raise NotImplementedError

    def inscription_of(self, inscription_id: int) -> Inscription:
        raise NotImplementedError

    def pending_withdrawals(self, account: str) -> int:
        raise NotImplementedError

    def native_balance(self, address: str) -> int:
        raise NotImplementedError

    def keccak_text(self, text: str) -> bytes:
        raise NotImplementedError

    def execute(self, intent: Intent, *, execute: bool) -> str | None:
        """Broadcast (or, when execute is False, only describe) an intent.

        Returns the transaction hash when a transaction was broadcast
        and confirmed, None for dry-runs and human-declined BAW sends.
        """
        raise NotImplementedError


# ---------------------------------------------------------------------------
# BAW transport — `baw` CLI, preview -> human confirms -> execute.
# ---------------------------------------------------------------------------

def _default_baw_runner(args: list[str]) -> dict:
    """Run the baw CLI and parse its --json output."""
    try:
        proc = subprocess.run(["baw", *args], capture_output=True, text=True,
                              timeout=180)
    except FileNotFoundError:
        raise AgentExit(
            "the `baw` CLI was not found on PATH — install it with "
            "`npm install -g @binance/agentic-wallet` (docs/BAW_OPERATIONS.md §0).")
    if proc.returncode != 0:
        detail = (proc.stderr or proc.stdout or "").strip()[:400]
        raise AgentExit(f"`baw {' '.join(args[:2])}` failed: {detail}")
    try:
        return json.loads(proc.stdout)
    except (ValueError, TypeError):
        raise AgentExit("could not parse the baw CLI output as JSON.")


def _find_key(obj, key: str):
    """Depth-first search for `key` in nested baw JSON output."""
    if isinstance(obj, dict):
        if key in obj and obj[key] is not None:
            return obj[key]
        for value in obj.values():
            found = _find_key(value, key)
            if found is not None:
                return found
    elif isinstance(obj, list):
        for item in obj:
            found = _find_key(item, key)
            if found is not None:
                return found
    return None


def _find_address(obj) -> str | None:
    """Find a wallet address in baw JSON: prefer address-named fields."""
    if isinstance(obj, dict):
        for key, value in obj.items():
            if ("address" in key.lower() and isinstance(value, str)
                    and _ADDRESS_RE.match(value)):
                return value
        for value in obj.values():
            found = _find_address(value)
            if found:
                return found
    elif isinstance(obj, list):
        for item in obj:
            found = _find_address(item)
            if found:
                return found
    elif isinstance(obj, str) and _ADDRESS_RE.match(obj):
        return obj
    return None


def _default_confirm(prompt: str) -> bool:
    """Interactive human confirmation for BAW executes (two-step rule)."""
    try:
        answer = input(prompt)
    except EOFError:
        return False
    return answer.strip().lower() == "yes"


class BawSender:
    """Sends through the Binance Agentic Wallet CLI.

    No private key exists in this mode — BAW signs inside Binance
    infrastructure. Every send follows the documented two-step rule:
    preview, show the parsed transaction and risks to the human, and
    execute only after an explicit confirmation.
    """

    def __init__(self, runner=None, confirm=None, out=print):
        self._runner = runner or _default_baw_runner
        self._confirm = confirm or _default_confirm
        self._out = out
        self._address: str | None = None

    @property
    def address(self) -> str:
        if self._address is None:
            data = self._runner(["wallet", "address", "--json"])
            address = _find_address(data)
            if not address:
                raise AgentExit(
                    "could not read the Agentic Wallet address from "
                    "`baw wallet address --json` — is BAW signed in?")
            self._address = address
        return self._address

    def check_dev_mode(self) -> None:
        data = self._runner(["wallet", "settings", "--json"])
        dev_mode = _find_key(data, "devMode")
        if not isinstance(dev_mode, dict) or dev_mode.get("enabled") is not True:
            raise AgentExit(
                "Developer Mode is not enabled on the Agentic Wallet, so "
                "contract calls cannot be previewed. Enable it in the "
                "Binance App (Agentic Wallet management page -> Settings "
                "-> Developer Mode) — see docs/BAW_OPERATIONS.md §0.")

    def send(self, w3, tx: dict) -> str | None:
        self.check_dev_mode()
        preview = self._runner([
            "contract-call", "preview",
            "--binanceChainId", str(BSC_CHAIN_ID),
            "--from", self.address,
            "--to", tx["to"],
            "--value", str(tx.get("value", 0)),
            "--inputData", tx["data"],
            "--json",
        ])
        error = preview.get("error") if isinstance(preview, dict) else None
        if (isinstance(preview, dict) and preview.get("success") is False) or error:
            raise AgentExit(
                "BAW preview failed or was intercepted — NOT executing. "
                f"Preview said: {json.dumps(error or preview, default=str)[:400]}")
        request_id = _find_key(preview, "requestId")
        if not request_id:
            raise AgentExit("BAW preview returned no requestId — NOT executing.")

        parsed = _find_key(preview, "parsedTx")
        risks = _find_key(preview, "risks")
        self._out("BAW preview — parsed transaction:")
        self._out(json.dumps(parsed, indent=2, default=str))
        if risks:
            self._out("BAW preview — risks:")
            self._out(json.dumps(risks, indent=2, default=str))
        if not self._confirm(
                "Execute this transaction via the Binance Agentic Wallet? "
                "Type 'yes' to confirm: "):
            self._out("Not confirmed by the human — skipping this send.")
            return None

        result = self._runner(["contract-call", "execute",
                               "--requestId", str(request_id), "--json"])
        tx_hash = _find_key(result, "txHash")
        status = _find_key(result, "status")
        self._out(f"BAW execute: status={status} txHash={tx_hash}")
        return tx_hash


class DirectSender:
    """Signs locally with the agent wallet's key (env only, never logged)."""

    def __init__(self, private_key: str):
        if Web3 is None:
            raise AgentExit(
                "web3 is not installed — run: pip install -r agent/requirements.txt")
        from eth_account import Account
        self._account = Account.from_key(private_key)
        self.address = self._account.address

    def send(self, w3, tx: dict) -> str:
        signed = self._account.sign_transaction(tx)
        raw = getattr(signed, "raw_transaction", None)
        if raw is None:
            raw = signed.rawTransaction
        tx_hash = w3.eth.send_raw_transaction(raw)
        receipt = w3.eth.wait_for_transaction_receipt(tx_hash, timeout=180)
        digest = tx_hash.hex()
        if not digest.startswith("0x"):
            digest = "0x" + digest
        if receipt["status"] != 1:
            raise AgentExit(f"transaction {digest} was mined but reverted on-chain.")
        return digest


# ---------------------------------------------------------------------------
# Web3Chain — the production Chain implementation.
# ---------------------------------------------------------------------------

class Web3Chain(Chain):
    def __init__(self, config: Config, sender, out=print):
        if Web3 is None:
            raise AgentExit(
                "web3 is not installed — run: pip install -r agent/requirements.txt")
        self.w3 = Web3(Web3.HTTPProvider(config.rpc_url))
        try:
            connected = self.w3.is_connected()
        except Exception:
            connected = False
        if not connected:
            raise AgentExit(f"cannot reach the BSC RPC endpoint {config.rpc_url}")
        self.gate = self.w3.eth.contract(
            address=Web3.to_checksum_address(config.gate_address), abi=GATE_ABI)
        self.market = self.w3.eth.contract(
            address=Web3.to_checksum_address(config.marketplace_address),
            abi=MARKETPLACE_ABI)
        self.sender = sender
        self._out = out

    @property
    def agent_address(self) -> str:
        return self.sender.address

    # -- reads ---------------------------------------------------------------
    def _read(self, fn, what: str):
        try:
            return fn.call()
        except AgentExit:
            raise
        except Exception as exc:  # contract reverts land here too
            raise AgentExit(f"chain read failed ({what}): {type(exc).__name__}: {exc}")

    def capability_of(self, capability_id: int) -> Capability:
        try:
            grantor, delegate, scope, expires_at, revoked, parent_id = (
                self.gate.functions.capabilityOf(capability_id).call())
        except Exception:
            # capabilityOf reverts UnknownCapability for ids never granted.
            raise AgentExit(
                f"capability #{capability_id} could not be read from the gate "
                "— unknown id (the gate reverts for ids that were never granted).")
        scope_hex = scope.hex() if isinstance(scope, (bytes, bytearray)) else str(scope)
        if not scope_hex.startswith("0x"):
            scope_hex = "0x" + scope_hex
        return Capability(grantor=grantor, delegate=delegate,
                          scope=scope_hex.lower(), expires_at=int(expires_at),
                          revoked=bool(revoked), parent_id=int(parent_id))

    def is_authorized(self, grantor, delegate, scope, capability_id) -> bool:
        scope_bytes = bytes.fromhex(scope[2:] if scope.startswith("0x") else scope)
        return bool(self._read(
            self.gate.functions.isAuthorized(grantor, delegate, scope_bytes,
                                             capability_id),
            "isAuthorized"))

    def is_registered(self, wallet) -> bool:
        return bool(self._read(self.gate.functions.isRegistered(wallet),
                               "isRegistered"))

    def is_frozen(self, wallet) -> bool:
        return bool(self._read(self.gate.functions.isFrozen(wallet), "isFrozen"))

    def has_agent_id(self, wallet) -> bool:
        return bool(self._read(self.gate.functions.hasAgentID(wallet), "hasAgentID"))

    def founding_seat_of(self, wallet) -> int:
        return int(self._read(self.gate.functions.foundingSeatOf(wallet),
                              "foundingSeatOf"))

    def block_timestamp(self) -> int:
        return int(self.w3.eth.get_block("latest")["timestamp"])

    def total_inscriptions(self) -> int:
        return int(self._read(self.market.functions.totalInscriptions(),
                              "totalInscriptions"))

    def free_mints_remaining(self) -> int:
        return int(self._read(self.market.functions.freeMintsRemaining(),
                              "freeMintsRemaining"))

    def mint_fee_due(self) -> int:
        return int(self._read(self.market.functions.mintFeeDue(), "mintFeeDue"))

    def listing_of(self, inscription_id) -> Listing:
        seller, price, active = self._read(
            self.market.functions.listingOf(inscription_id), "listingOf")
        return Listing(seller=seller, price_wei=int(price), active=bool(active))

    def inscription_of(self, inscription_id) -> Inscription:
        try:
            creator, owner, content_hash, content_type, payload_uri = (
                self.market.functions.inscriptionOf(inscription_id).call())
        except Exception:
            raise AgentExit(f"inscription #{inscription_id} does not exist.")
        hash_hex = (content_hash.hex()
                    if isinstance(content_hash, (bytes, bytearray))
                    else str(content_hash))
        if not hash_hex.startswith("0x"):
            hash_hex = "0x" + hash_hex
        return Inscription(creator=creator, owner=owner,
                           content_hash=hash_hex.lower(),
                           content_type=content_type, payload_uri=payload_uri)

    def pending_withdrawals(self, account) -> int:
        return int(self._read(self.market.functions.pendingWithdrawals(account),
                              "pendingWithdrawals"))

    def native_balance(self, address) -> int:
        return int(self.w3.eth.get_balance(address))

    def keccak_text(self, text: str) -> bytes:
        return bytes(Web3.keccak(text=text))

    # -- writes --------------------------------------------------------------
    def execute(self, intent: Intent, *, execute: bool) -> str | None:
        fn = getattr(self.market.functions, intent.function)(*intent.args)
        try:
            tx = fn.build_transaction({"from": self.sender.address,
                                       "value": intent.value_wei})
        except Exception as exc:
            raise AgentExit(
                "the transaction could not be built — it would most likely "
                f"revert on-chain: {type(exc).__name__}: {exc}")
        if not execute:
            data = tx.get("data", "")
            self._out(f"  [dry-run] would call {intent.function} on {tx['to']}")
            self._out(f"            value: {tx.get('value', 0)} wei · "
                      f"calldata: {data[:74]}{'…' if len(data) > 74 else ''}")
            return None
        try:
            return self.sender.send(self.w3, tx)
        except AgentExit:
            raise
        except Exception as exc:
            raise AgentExit(f"send failed: {type(exc).__name__}: {exc}")


def build_chain(config: Config) -> Chain:
    """Wire the production chain + transport from config."""
    if config.via == "baw":
        sender = BawSender()
        _ = sender.address  # fail early if BAW is not signed in
    else:
        sender = DirectSender(config.private_key)
    return Web3Chain(config, sender)


# ---------------------------------------------------------------------------
# The agent itself
# ---------------------------------------------------------------------------

class Agent:
    def __init__(self, config: Config, chain: Chain, out=print, sleep=time.sleep):
        self.config = config
        self.chain = chain
        self.out = out
        self._sleep = sleep

    # -- preflight ------------------------------------------------------------
    def require_capability(self, action: str | None = None) -> Capability:
        """Fail-closed verification of the agent's capability.

        Raises AgentExit (nothing is sent) unless the capability exists,
        belongs to THIS agent wallet, is unrevoked and unexpired, matches
        the scope `action` needs, and the gate's live `isAuthorized`
        re-check passes right now.
        """
        cap_id = self.config.capability_id
        cap = self.chain.capability_of(cap_id)
        agent = self.chain.agent_address

        if cap.delegate.lower() != agent.lower():
            raise AgentExit(
                f"capability #{cap_id} was granted to delegate {cap.delegate}, "
                f"but this agent's wallet is {agent} — refusing to act on "
                "someone else's capability. Nothing was sent.")
        if cap.revoked:
            raise AgentExit(
                f"capability #{cap_id} has been revoked by its grantor "
                f"{cap.grantor}. Nothing was sent.")
        now = self.chain.block_timestamp()
        if now > cap.expires_at:
            raise AgentExit(
                f"capability #{cap_id} expired at {fmt_ts(cap.expires_at)} "
                f"(chain time {fmt_ts(now)}). Nothing was sent.")
        if action is not None and cap.scope.lower() != SCOPE_HASHES[action]:
            held = scope_label(cap.scope) or cap.scope
            raise AgentExit(
                f"capability #{cap_id} holds scope {held}, but '{action}' "
                f"needs scope {SCOPE_LABELS[action]}. Scopes are separate "
                "grants (one capability per scope) — ask the principal to "
                "grant the matching capability. Nothing was sent.")
        if not self.chain.is_authorized(cap.grantor, agent, cap.scope, cap_id):
            reasons = []
            if not self.chain.is_registered(cap.grantor):
                reasons.append("the grantor is not registered in the gate")
            if self.chain.is_frozen(cap.grantor):
                reasons.append("the grantor's PASS is frozen (panic freeze)")
            if not self.chain.has_agent_id(cap.grantor):
                reasons.append("the grantor no longer holds an Agent ID")
            if cap.parent_id:
                reasons.append(
                    f"its parent capability #{cap.parent_id} may be revoked "
                    "or expired (sub-delegations die with their parent)")
            detail = "; ".join(reasons) or "the gate reports not authorized"
            raise AgentExit(
                f"gate.isAuthorized is false for capability #{cap_id}: "
                f"{detail}. Nothing was sent.")
        return cap

    def banner(self, cap: Capability) -> None:
        label = scope_label(cap.scope) or cap.scope
        self.out(
            f"agent {self.chain.agent_address} acting for principal "
            f"{cap.grantor} via capability #{self.config.capability_id} "
            f"(scope {label}, expires {fmt_ts(cap.expires_at)})")

    def _execute(self, intent: Intent, action: str) -> str | None:
        # Re-verify authorization immediately before signing/broadcasting:
        # a capability revoked or frozen since the preflight must stop
        # this send, not just the next run.
        self.require_capability(action)
        result = self.chain.execute(intent, execute=self.config.execute)
        if self.config.execute:
            if result:
                self.out(f"  ✓ {intent.description} — tx {result}")
            else:
                self.out(f"  ↷ {intent.description} — not broadcast (declined)")
        else:
            self.out(f"  [dry-run] {intent.description}")
        return result

    # -- modes ------------------------------------------------------------------
    def run_status(self) -> None:
        cfg = self.config
        self.out("BIP4444 reference agent — status")
        for line in cfg.summary_lines():
            self.out(f"  {line}")
        self.out(f"  agent wallet: {self.chain.agent_address}")
        self.out(f"  agent balance: {wei_to_bnb(self.chain.native_balance(self.chain.agent_address))} BNB")

        cap = self.chain.capability_of(cfg.capability_id)
        label = scope_label(cap.scope) or "(unknown scope)"
        self.out(f"capability #{cfg.capability_id}:")
        self.out(f"  principal (grantor): {cap.grantor}")
        self.out(f"  delegate: {cap.delegate}")
        self.out(f"  scope: {label} [{cap.scope}]")
        self.out(f"  expires: {fmt_ts(cap.expires_at)}")
        self.out(f"  revoked: {cap.revoked} · parent capability: "
                 f"{cap.parent_id if cap.parent_id else 'none (root grant)'}")
        authorized = self.chain.is_authorized(cap.grantor, cap.delegate,
                                              cap.scope, cfg.capability_id)
        self.out(f"  isAuthorized (live): {authorized}")
        if not authorized:
            self.out(f"  grantor registered: {self.chain.is_registered(cap.grantor)}")
            self.out(f"  grantor frozen: {self.chain.is_frozen(cap.grantor)}")
            self.out(f"  grantor holds Agent ID: {self.chain.has_agent_id(cap.grantor)}")
        seat = self.chain.founding_seat_of(cap.grantor)
        self.out(f"  principal's Founding seat: {seat if seat else 'none'}")
        self.out(f"  principal's pull balance (sale proceeds): "
                 f"{wei_to_bnb(self.chain.pending_withdrawals(cap.grantor))} BNB")

        total = self.chain.total_inscriptions()
        owned, listed = [], []
        for iid in range(1, total + 1):
            ins = self.chain.inscription_of(iid)
            if ins.owner.lower() == cap.grantor.lower():
                owned.append(iid)
            listing = self.chain.listing_of(iid)
            if listing.active and listing.seller.lower() == cap.grantor.lower():
                listed.append(iid)
        self.out("marketplace:")
        self.out(f"  total inscriptions: {total}")
        self.out(f"  free mints remaining: {self.chain.free_mints_remaining()} "
                 f"(next mint fee due: {wei_to_bnb(self.chain.mint_fee_due())} BNB)")
        self.out(f"  principal owns inscriptions: {owned or 'none'}")
        self.out(f"  principal has listed: {listed or 'none'}")

    def run_watch_buy(self, *, poll_interval: float = 20.0,
                      max_polls: int | None = None) -> int:
        cfg = self.config
        if cfg.max_buy_price_wei is None or cfg.max_total_spend_wei is None:
            raise AgentExit(
                "watch-buy refuses to run without spend caps: set "
                "MAX_BUY_PRICE_BNB and MAX_TOTAL_SPEND_BNB in the "
                "environment first.")
        cap = self.require_capability("buy")
        self.banner(cap)
        self.out(f"watch-buy: per-buy cap {wei_to_bnb(cfg.max_buy_price_wei)} BNB · "
                 f"total cap {wei_to_bnb(cfg.max_total_spend_wei)} BNB · "
                 f"poll every {poll_interval}s")

        spent = 0
        polls = 0
        while True:
            polls += 1
            bought = 0
            total = self.chain.total_inscriptions()
            for iid in range(1, total + 1):
                listing = self.chain.listing_of(iid)
                if not listing.active:
                    continue
                if listing.seller.lower() == cap.grantor.lower():
                    self.out(f"  #{iid}: the principal's own listing — skipped "
                             "(the contract forbids self-purchase)")
                    continue
                if listing.price_wei > cfg.max_buy_price_wei:
                    self.out(f"  #{iid}: {wei_to_bnb(listing.price_wei)} BNB is "
                             f"above the per-buy cap — skipped")
                    continue
                if spent + listing.price_wei > cfg.max_total_spend_wei:
                    self.out(f"  #{iid}: buying at {wei_to_bnb(listing.price_wei)} "
                             f"BNB would exceed the total spend cap "
                             f"({wei_to_bnb(spent)} already spent) — skipped")
                    continue
                intent = Intent(
                    function="buy",
                    args=(iid, cfg.capability_id),
                    value_wei=listing.price_wei,
                    description=(f"buy inscription #{iid} for "
                                 f"{wei_to_bnb(listing.price_wei)} BNB — the "
                                 f"inscription goes to principal {cap.grantor}; "
                                 "the agent wallet only pays"))
                self._execute(intent, "buy")
                spent += listing.price_wei
                bought += 1
                if spent >= cfg.max_total_spend_wei:
                    break
            self.out(f"  poll {polls}: {bought} purchase(s) this poll · "
                     f"cumulative spend {wei_to_bnb(spent)} BNB")
            if spent >= cfg.max_total_spend_wei:
                self.out("total spend cap reached — stopping.")
                break
            if max_polls is not None and polls >= max_polls:
                break
            if not cfg.execute:
                self.out("dry-run: single poll only (pass --max-polls N to "
                         "plan over more polls).")
                break
            self._sleep(poll_interval)
        return spent

    def run_inscribe(self, content_hash: bytes, content_type: str,
                     payload_uri: str) -> None:
        cap = self.require_capability("inscribe")
        self.banner(cap)
        remaining = self.chain.free_mints_remaining()
        fee = self.chain.mint_fee_due()
        if remaining > 0:
            self.out(f"free-mint window: {remaining} free inscription(s) left — "
                     "this mint attaches 0 BNB (any fee sent in the free window "
                     "would be refunded on-chain, so the agent sends none).")
        else:
            self.out(f"free-mint window exhausted — this mint attaches the "
                     f"{wei_to_bnb(fee)} BNB mint fee, forwarded on-chain to "
                     "the Treasury Safe.")
        intent = Intent(
            function="inscribe",
            args=(content_hash, content_type, payload_uri,
                  self.config.capability_id),
            value_wei=fee,
            description=(f"inscribe a {content_type} inscription "
                         f"({payload_uri}) owned by principal {cap.grantor}"))
        self._execute(intent, "inscribe")

    def run_list(self, inscription_id: int, price_bnb: str) -> None:
        cap = self.require_capability("list")
        self.banner(cap)
        price_wei = bnb_to_wei(price_bnb)
        if price_wei <= 0:
            raise AgentExit("the listing price must be greater than zero "
                            "(the contract reverts with PriceZero).")
        ins = self.chain.inscription_of(inscription_id)
        if ins.owner.lower() != cap.grantor.lower():
            raise AgentExit(
                f"inscription #{inscription_id} is owned by {ins.owner}, not "
                f"by the principal {cap.grantor} — the agent can only list "
                "the principal's inscriptions. Nothing was sent.")
        if self.chain.listing_of(inscription_id).active:
            raise AgentExit(f"inscription #{inscription_id} is already listed. "
                            "Nothing was sent.")
        intent = Intent(
            function="list",
            args=(inscription_id, price_wei, self.config.capability_id),
            value_wei=0,
            description=(f"list inscription #{inscription_id} for "
                         f"{wei_to_bnb(price_wei)} BNB (escrowed by the "
                         "marketplace while listed)"))
        self._execute(intent, "list")


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def parse_args(argv=None):
    parser = argparse.ArgumentParser(
        prog="bip4444_agent",
        description="BIP4444 reference agent — runs the inscription "
                    "marketplace as a PASS delegate, inside one scoped, "
                    "expiring capability. Dry-run by default.")
    parser.add_argument("--via", choices=["direct", "baw"], default="direct",
                        help="transport: direct web3.py signing with "
                             "AGENT_PRIVATE_KEY, or the Binance Agentic "
                             "Wallet CLI (preview -> human confirm -> execute)")
    parser.add_argument("--execute", action="store_true",
                        help="actually broadcast transactions "
                             "(default: dry-run, prints what it would do)")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("status", help="print capability, authorization and "
                                  "marketplace state; sends nothing")

    wb = sub.add_parser("watch-buy", help="poll listings and buy those "
                                          "within the configured caps")
    wb.add_argument("--poll-interval", type=float, default=20.0,
                    help="seconds between polls in --execute mode")
    wb.add_argument("--max-polls", type=int, default=None,
                    help="stop after N polls (default: until the total "
                         "spend cap is reached)")

    ins = sub.add_parser("inscribe", help="inscribe one item for the principal")
    ins.add_argument("--content-type", required=True,
                     help='e.g. "text/plain" or "image/png"')
    ins.add_argument("--payload-uri", required=True,
                     help="where the payload lives, e.g. ipfs://<CID>")
    group = ins.add_mutually_exclusive_group(required=True)
    group.add_argument("--content-hash",
                       help="32-byte content hash, 0x-prefixed hex")
    group.add_argument("--content-text",
                       help="hash this text client-side (keccak256 of its "
                            "UTF-8 bytes, same convention as the demo)")

    li = sub.add_parser("list", help="list a principal-owned inscription")
    li.add_argument("--inscription-id", type=int, required=True)
    li.add_argument("--price-bnb", required=True,
                    help="listing price in BNB, e.g. 0.05")
    return parser.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    env = os.environ
    secrets = [env.get("AGENT_PRIVATE_KEY", "")]
    try:
        config = load_config(env, via=args.via, execute=args.execute)
        chain = build_chain(config)
        agent = Agent(config, chain)
        if args.command == "status":
            agent.run_status()
        elif args.command == "watch-buy":
            agent.run_watch_buy(poll_interval=args.poll_interval,
                                max_polls=args.max_polls)
        elif args.command == "inscribe":
            if args.content_hash:
                content_hash = parse_content_hash(args.content_hash)
            else:
                content_hash = chain.keccak_text(args.content_text)
            agent.run_inscribe(content_hash, args.content_type, args.payload_uri)
        elif args.command == "list":
            agent.run_list(args.inscription_id, args.price_bnb)
        return 0
    except AgentExit as exc:
        print(f"error: {scrub(str(exc), secrets)}", file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        print("\ninterrupted — stopped. Nothing further will be sent.",
              file=sys.stderr)
        return 130


if __name__ == "__main__":
    sys.exit(main())
