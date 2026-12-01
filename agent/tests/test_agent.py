"""Unit tests for the BIP4444 reference agent.

Everything runs against an in-memory FakeChain — no network, no real
web3 calls, no real keys. The properties under test are the agent's
safety model: fail-closed preflight, spend caps, dry-run by default,
per-send authorization re-checks, the free-mint fee rule, BAW's
two-step rule, and private-key hygiene.
"""

import hashlib

import pytest

import bip4444_agent as ag

AGENT_ADDR = "0x1111111111111111111111111111111111111111"
GRANTOR = "0x2222222222222222222222222222222222222222"
OTHER = "0x3333333333333333333333333333333333333333"
NOW = 1_900_000_000
MINT_FEE_WEI = 4_000_000_000_000_000  # 0.004 BNB


def make_capability(**overrides):
    base = dict(grantor=GRANTOR, delegate=AGENT_ADDR,
                scope=ag.SCOPE_HASHES["buy"], expires_at=NOW + 86_400,
                revoked=False, parent_id=0)
    base.update(overrides)
    return ag.Capability(**base)


def make_config(**overrides):
    base = dict(rpc_url="http://localhost:8545",
                gate_address="0x" + "a" * 40,
                marketplace_address="0x" + "b" * 40,
                capability_id=7,
                private_key="0x" + "11" * 32,
                max_buy_price_wei=ag.bnb_to_wei("0.05"),
                max_total_spend_wei=ag.bnb_to_wei("0.20"),
                via="direct", execute=True)
    base.update(overrides)
    return ag.Config(**base)


class FakeChain(ag.Chain):
    """In-memory Chain. `sent` records broadcasts, `dry_run` records
    intents that were only described. Nothing here touches a network."""

    def __init__(self, capability=None, *, authorized=True, now=NOW,
                 listings=None, inscriptions=None, free_remaining=44,
                 mint_fee_due_wei=0, registered=True, frozen=False,
                 has_agent_id=True, revoke_after_first_send=False):
        self._capability = capability if capability is not None else make_capability()
        self._authorized = authorized
        self._now = now
        self.listings = listings or {}
        self.inscriptions = inscriptions or {}
        self._free_remaining = free_remaining
        self._mint_fee_due = mint_fee_due_wei
        self._registered = registered
        self._frozen = frozen
        self._has_agent_id = has_agent_id
        self.revoke_after_first_send = revoke_after_first_send
        self.sent: list[ag.Intent] = []
        self.dry_run: list[ag.Intent] = []
        self.auth_checks = 0

    @property
    def agent_address(self):
        return AGENT_ADDR

    def capability_of(self, capability_id):
        if self._capability is None:
            raise ag.AgentExit("unknown capability id")
        return self._capability

    def is_authorized(self, grantor, delegate, scope, capability_id):
        self.auth_checks += 1
        return self._authorized

    def is_registered(self, wallet):
        return self._registered

    def is_frozen(self, wallet):
        return self._frozen

    def has_agent_id(self, wallet):
        return self._has_agent_id

    def founding_seat_of(self, wallet):
        return 0

    def block_timestamp(self):
        return self._now

    def total_inscriptions(self):
        ids = list(self.listings) + list(self.inscriptions)
        return max(ids) if ids else 0

    def free_mints_remaining(self):
        return self._free_remaining

    def mint_fee_due(self):
        return self._mint_fee_due

    def listing_of(self, inscription_id):
        return self.listings.get(
            inscription_id, ag.Listing(seller=ag._ZERO_ADDRESS, price_wei=0,
                                       active=False))

    def inscription_of(self, inscription_id):
        if inscription_id not in self.inscriptions:
            raise ag.AgentExit(f"inscription #{inscription_id} does not exist.")
        return self.inscriptions[inscription_id]

    def pending_withdrawals(self, account):
        return 0

    def native_balance(self, address):
        return 0

    def keccak_text(self, text):
        return hashlib.sha3_256(text.encode()).digest()  # test stub

    def execute(self, intent, *, execute):
        if execute:
            self.sent.append(intent)
            if self.revoke_after_first_send:
                self._authorized = False
            return "0x" + "ab" * 32
        self.dry_run.append(intent)
        return None


def quiet_agent(config, chain):
    return ag.Agent(config, chain, out=lambda *a, **k: None,
                    sleep=lambda s: None)


# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

def test_scope_hashes_match_the_contract_constants():
    # Values pinned in docs/BAW_OPERATIONS.md §3 and the marketplace's
    # SCOPE_* constants; re-derive them whenever web3 is available.
    assert ag.SCOPE_HASHES["inscribe"] == \
        "0xdca0df179cea3e52826f3bc3b126439842a4bd07d4708a64d0a6621bfb46ad81"
    assert ag.SCOPE_HASHES["list"] == \
        "0x708a6f6ec5f30cf4fdf92a36afe6a1b99eba11f2bd07c2109ec33ad0e7afa99e"
    assert ag.SCOPE_HASHES["buy"] == \
        "0x5bddb1d881d4140812f994edd75905f93196c560beee9fd8a41d0dbcb862f950"
    if ag.Web3 is not None:
        for action, label in ag.SCOPE_LABELS.items():
            derived = "0x" + bytes(ag.Web3.keccak(text=label)).hex()
            assert derived == ag.SCOPE_HASHES[action]


def test_bnb_wei_conversion_is_exact():
    assert ag.bnb_to_wei("0.004") == MINT_FEE_WEI
    assert ag.bnb_to_wei("1") == 10 ** 18
    assert ag.wei_to_bnb(MINT_FEE_WEI) == "0.004"
    with pytest.raises(ag.AgentExit):
        ag.bnb_to_wei("0.0000000000000000001")  # 19 decimal places


# ---------------------------------------------------------------------------
# Fail-closed preflight — nothing is ever sent
# ---------------------------------------------------------------------------

def test_revoked_capability_exits_without_sending():
    chain = FakeChain(make_capability(revoked=True))
    with pytest.raises(ag.AgentExit, match="revoked"):
        quiet_agent(make_config(), chain).run_watch_buy(max_polls=1)
    assert chain.sent == [] and chain.dry_run == []


def test_expired_capability_exits_without_sending():
    chain = FakeChain(make_capability(expires_at=NOW - 1))
    with pytest.raises(ag.AgentExit, match="expired"):
        quiet_agent(make_config(), chain).run_watch_buy(max_polls=1)
    assert chain.sent == [] and chain.dry_run == []


def test_wrong_scope_capability_exits_without_sending():
    # A list-scoped capability must not buy, and must not inscribe.
    chain = FakeChain(make_capability(scope=ag.SCOPE_HASHES["list"]))
    with pytest.raises(ag.AgentExit, match="scope"):
        quiet_agent(make_config(), chain).run_watch_buy(max_polls=1)
    assert chain.sent == [] and chain.dry_run == []

    chain2 = FakeChain(make_capability(scope=ag.SCOPE_HASHES["buy"]))
    with pytest.raises(ag.AgentExit, match="scope"):
        quiet_agent(make_config(), chain2).run_inscribe(
            b"\x00" * 32, "text/plain", "ipfs://x")
    assert chain2.sent == [] and chain2.dry_run == []


def test_frozen_grantor_exits_without_sending():
    chain = FakeChain(authorized=False, frozen=True)
    with pytest.raises(ag.AgentExit, match="frozen"):
        quiet_agent(make_config(), chain).run_watch_buy(max_polls=1)
    assert chain.sent == [] and chain.dry_run == []


def test_unregistered_grantor_exits_without_sending():
    chain = FakeChain(authorized=False, registered=False)
    with pytest.raises(ag.AgentExit, match="not registered"):
        quiet_agent(make_config(), chain).run_watch_buy(max_polls=1)
    assert chain.sent == [] and chain.dry_run == []


def test_capability_granted_to_another_wallet_exits():
    chain = FakeChain(make_capability(delegate=OTHER))
    with pytest.raises(ag.AgentExit, match="someone else's capability"):
        quiet_agent(make_config(), chain).run_watch_buy(max_polls=1)
    assert chain.sent == [] and chain.dry_run == []


def test_unknown_capability_exits():
    chain = FakeChain()
    chain._capability = None
    with pytest.raises(ag.AgentExit, match="unknown"):
        quiet_agent(make_config(), chain).run_watch_buy(max_polls=1)
    assert chain.sent == [] and chain.dry_run == []


# ---------------------------------------------------------------------------
# watch-buy caps
# ---------------------------------------------------------------------------

def listing(price_bnb, seller=OTHER):
    return ag.Listing(seller=seller, price_wei=ag.bnb_to_wei(price_bnb),
                      active=True)


def test_watch_buy_refuses_listings_above_the_price_cap():
    chain = FakeChain(listings={1: listing("0.06"), 2: listing("0.05")})
    cfg = make_config(max_total_spend_wei=ag.bnb_to_wei("1"))
    quiet_agent(cfg, chain).run_watch_buy(max_polls=1)
    assert [i.args[0] for i in chain.sent] == [2]  # only the at-cap listing


def test_watch_buy_total_spend_cap_stops_the_loop():
    chain = FakeChain(listings={1: listing("0.03"), 2: listing("0.02")})
    cfg = make_config(max_total_spend_wei=ag.bnb_to_wei("0.05"))
    spent = quiet_agent(cfg, chain).run_watch_buy()  # no max_polls: cap ends it
    assert spent == ag.bnb_to_wei("0.05")
    assert len(chain.sent) == 2


def test_watch_buy_never_breaches_the_total_cap():
    chain = FakeChain(listings={1: listing("0.03"), 2: listing("0.03")})
    cfg = make_config(max_total_spend_wei=ag.bnb_to_wei("0.05"))
    quiet_agent(cfg, chain).run_watch_buy(max_polls=1)
    assert len(chain.sent) == 1  # the second would take spend to 0.06 > 0.05


def test_watch_buy_skips_the_principals_own_listings():
    chain = FakeChain(listings={1: listing("0.01", seller=GRANTOR)})
    quiet_agent(make_config(), chain).run_watch_buy(max_polls=1)
    assert chain.sent == []


def test_watch_buy_refuses_to_run_without_caps():
    chain = FakeChain(listings={1: listing("0.01")})
    cfg = make_config(max_buy_price_wei=None, max_total_spend_wei=None)
    with pytest.raises(ag.AgentExit, match="spend caps"):
        quiet_agent(cfg, chain).run_watch_buy(max_polls=1)
    assert chain.sent == []


def test_authorization_is_rechecked_before_every_send():
    chain = FakeChain(listings={1: listing("0.01"), 2: listing("0.01")},
                      revoke_after_first_send=True)
    with pytest.raises(ag.AgentExit, match="isAuthorized is false"):
        quiet_agent(make_config(), chain).run_watch_buy(max_polls=1)
    assert len(chain.sent) == 1  # the second buy was stopped pre-send
    assert chain.auth_checks >= 3  # preflight + one re-check per send


# ---------------------------------------------------------------------------
# Dry-run by default
# ---------------------------------------------------------------------------

def test_dry_run_never_broadcasts():
    cfg = make_config(execute=False)

    chain = FakeChain(listings={1: listing("0.01")})
    quiet_agent(cfg, chain).run_watch_buy()
    assert chain.sent == [] and len(chain.dry_run) == 1

    chain = FakeChain(make_capability(scope=ag.SCOPE_HASHES["inscribe"]))
    quiet_agent(cfg, chain).run_inscribe(b"\x01" * 32, "text/plain", "ipfs://x")
    assert chain.sent == [] and len(chain.dry_run) == 1

    chain = FakeChain(
        make_capability(scope=ag.SCOPE_HASHES["list"]),
        inscriptions={5: ag.Inscription(creator=GRANTOR, owner=GRANTOR,
                                        content_hash="0x" + "00" * 32,
                                        content_type="text/plain",
                                        payload_uri="ipfs://x")})
    quiet_agent(cfg, chain).run_list(5, "0.05")
    assert chain.sent == [] and len(chain.dry_run) == 1


# ---------------------------------------------------------------------------
# Inscribe — the free-mint fee rule
# ---------------------------------------------------------------------------

def inscribe_agent(chain, execute=True):
    cfg = make_config(execute=execute)
    return quiet_agent(cfg, chain)


def test_inscribe_inside_free_window_attaches_no_fee():
    chain = FakeChain(make_capability(scope=ag.SCOPE_HASHES["inscribe"]),
                      free_remaining=5, mint_fee_due_wei=0)
    inscribe_agent(chain).run_inscribe(b"\x02" * 32, "text/plain", "ipfs://a")
    assert len(chain.sent) == 1
    assert chain.sent[0].value_wei == 0
    assert chain.sent[0].args[3] == 7  # the capability id is passed through


def test_inscribe_after_free_quota_attaches_the_mint_fee():
    chain = FakeChain(make_capability(scope=ag.SCOPE_HASHES["inscribe"]),
                      free_remaining=0, mint_fee_due_wei=MINT_FEE_WEI)
    inscribe_agent(chain).run_inscribe(b"\x02" * 32, "text/plain", "ipfs://a")
    assert len(chain.sent) == 1
    assert chain.sent[0].value_wei == MINT_FEE_WEI  # exactly 0.004 BNB


# ---------------------------------------------------------------------------
# List — only the principal's inscriptions
# ---------------------------------------------------------------------------

def test_list_refuses_inscriptions_the_principal_does_not_own():
    chain = FakeChain(
        make_capability(scope=ag.SCOPE_HASHES["list"]),
        inscriptions={5: ag.Inscription(creator=OTHER, owner=OTHER,
                                        content_hash="0x" + "00" * 32,
                                        content_type="text/plain",
                                        payload_uri="ipfs://x")})
    with pytest.raises(ag.AgentExit, match="can only list"):
        quiet_agent(make_config(), chain).run_list(5, "0.05")
    assert chain.sent == [] and chain.dry_run == []


def test_list_passes_price_and_capability():
    chain = FakeChain(
        make_capability(scope=ag.SCOPE_HASHES["list"]),
        inscriptions={5: ag.Inscription(creator=GRANTOR, owner=GRANTOR,
                                        content_hash="0x" + "00" * 32,
                                        content_type="text/plain",
                                        payload_uri="ipfs://x")})
    quiet_agent(make_config(), chain).run_list(5, "0.05")
    assert chain.sent[0].args == (5, ag.bnb_to_wei("0.05"), 7)
    assert chain.sent[0].value_wei == 0


# ---------------------------------------------------------------------------
# Status
# ---------------------------------------------------------------------------

def test_status_reports_the_capability(capsys):
    chain = FakeChain()
    ag.Agent(make_config(execute=False), chain).run_status()
    out = capsys.readouterr().out
    assert "bip4444:marketplace:buy" in out
    assert GRANTOR in out
    assert "isAuthorized (live): True" in out


# ---------------------------------------------------------------------------
# Config + private-key hygiene
# ---------------------------------------------------------------------------

SENTINEL_KEY = "0x" + "deadbeef" * 8


def base_env(**overrides):
    env = {"GATE_ADDRESS": "0x" + "a" * 40,
           "MARKETPLACE_ADDRESS": "0x" + "b" * 40,
           "CAPABILITY_ID": "7",
           "AGENT_PRIVATE_KEY": SENTINEL_KEY}
    env.update(overrides)
    return env


def test_load_config_requires_addresses_capability_and_key():
    with pytest.raises(ag.AgentExit, match="GATE_ADDRESS"):
        ag.load_config(base_env(GATE_ADDRESS=""))
    with pytest.raises(ag.AgentExit, match="GATE_ADDRESS"):
        ag.load_config(base_env(GATE_ADDRESS=ag._ZERO_ADDRESS))
    with pytest.raises(ag.AgentExit, match="CAPABILITY_ID"):
        ag.load_config(base_env(CAPABILITY_ID="0"))
    with pytest.raises(ag.AgentExit, match="AGENT_PRIVATE_KEY"):
        ag.load_config(base_env(AGENT_PRIVATE_KEY=""))


def test_malformed_key_error_does_not_echo_the_value():
    bad = "0xZZZ-not-a-key"
    with pytest.raises(ag.AgentExit) as excinfo:
        ag.load_config(base_env(AGENT_PRIVATE_KEY=bad))
    assert bad not in str(excinfo.value)


def test_private_key_never_appears_in_output(monkeypatch, capsys):
    for name, value in base_env(MAX_BUY_PRICE_BNB="0.05",
                                MAX_TOTAL_SPEND_BNB="0.20").items():
        monkeypatch.setenv(name, value)

    chain = FakeChain()
    monkeypatch.setattr(ag, "build_chain", lambda cfg: chain)
    assert ag.main(["status"]) == 0
    captured = capsys.readouterr()
    assert SENTINEL_KEY not in captured.out
    assert SENTINEL_KEY not in captured.err

    # Failure path: a revoked capability must also leak nothing.
    chain2 = FakeChain(make_capability(revoked=True))
    monkeypatch.setattr(ag, "build_chain", lambda cfg: chain2)
    assert ag.main(["--execute", "watch-buy"]) == 2
    captured = capsys.readouterr()
    assert "revoked" in captured.err
    assert SENTINEL_KEY not in captured.out
    assert SENTINEL_KEY not in captured.err

    # And the config's own representations are clean.
    cfg = ag.load_config(base_env())
    assert SENTINEL_KEY not in repr(cfg)
    assert SENTINEL_KEY not in "\n".join(cfg.summary_lines())


# ---------------------------------------------------------------------------
# BAW transport — preview -> human confirms -> execute
# ---------------------------------------------------------------------------

class FakeBawRunner:
    def __init__(self, *, dev_enabled=True, preview=None, execute_result=None):
        self.calls: list[list[str]] = []
        self.dev_enabled = dev_enabled
        self.preview = preview or {
            "success": True,
            "data": {"requestId": "req-1",
                     "parsedTx": {"transactionType": "ContractCall"},
                     "risks": {"riskDetails": []}}}
        self.execute_result = execute_result or {
            "success": True,
            "data": {"status": "BROADCASTED", "txHash": "0x" + "cd" * 32}}

    def __call__(self, args):
        self.calls.append(list(args))
        if args[:2] == ["wallet", "settings"]:
            return {"data": {"devMode": {"enabled": self.dev_enabled}}}
        if args[:2] == ["wallet", "address"]:
            return {"data": {"address": AGENT_ADDR}}
        if args[:2] == ["contract-call", "preview"]:
            return self.preview
        if args[:2] == ["contract-call", "execute"]:
            return self.execute_result
        raise AssertionError(f"unexpected baw call: {args}")

    def called(self, *prefix):
        return any(call[:len(prefix)] == list(prefix) for call in self.calls)


TX = {"to": "0x" + "b" * 40, "value": 0, "data": "0x1234abcd"}


def test_baw_human_decline_means_no_execute():
    runner = FakeBawRunner()
    sender = ag.BawSender(runner=runner, confirm=lambda prompt: False,
                          out=lambda *a, **k: None)
    assert sender.send(None, TX) is None
    assert runner.called("contract-call", "preview")
    assert not runner.called("contract-call", "execute")


def test_baw_confirm_executes_the_previewed_request():
    runner = FakeBawRunner()
    sender = ag.BawSender(runner=runner, confirm=lambda prompt: True,
                          out=lambda *a, **k: None)
    result = sender.send(None, TX)
    assert result == "0x" + "cd" * 32
    kinds = [tuple(c[:2]) for c in runner.calls]
    assert kinds.index(("contract-call", "preview")) < \
        kinds.index(("contract-call", "execute"))
    execute_call = next(c for c in runner.calls
                        if c[:2] == ["contract-call", "execute"])
    assert "req-1" in execute_call  # the requestId from the preview


def test_baw_dev_mode_off_blocks_before_preview():
    runner = FakeBawRunner(dev_enabled=False)
    sender = ag.BawSender(runner=runner, confirm=lambda prompt: True,
                          out=lambda *a, **k: None)
    with pytest.raises(ag.AgentExit, match="Developer Mode"):
        sender.send(None, TX)
    assert not runner.called("contract-call", "preview")
    assert not runner.called("contract-call", "execute")


def test_baw_intercepted_preview_never_executes():
    runner = FakeBawRunner(preview={
        "success": False,
        "error": {"code": 351803, "message": "High risk transaction"}})
    sender = ag.BawSender(runner=runner, confirm=lambda prompt: True,
                          out=lambda *a, **k: None)
    with pytest.raises(ag.AgentExit, match="preview"):
        sender.send(None, TX)
    assert not runner.called("contract-call", "execute")
