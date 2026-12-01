// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {BIPAgentIDGate} from "../contracts/src/BIPAgentIDGate.sol";
import {BIPInscriptionMarketplace} from "../contracts/src/BIPInscriptionMarketplace.sol";
import {MockAgentID} from "./mocks/MockAgentID.sol";
import {MockERC8004Identity} from "./mocks/MockERC8004Identity.sol";

contract BIPInscriptionMarketplaceTest is Test {
    BIPAgentIDGate internal gate;
    BIPInscriptionMarketplace internal market;
    MockAgentID internal agentID;
    MockERC8004Identity internal identity;

    address internal admin = address(0xA11CE);
    address internal treasury = address(0x7EA5);
    address internal alice = address(0xA11CE1);
    address internal bob = address(0xB0B);
    address internal carol = address(0xCA401);
    address internal agent = address(0xA6E77); // delegate (BAW sub-agent wallet)
    address internal stranger = address(0x577);

    bytes32 internal constant SCOPE_INSCRIBE = keccak256("bip4444:marketplace:inscribe");
    bytes32 internal constant SCOPE_LIST = keccak256("bip4444:marketplace:list");
    bytes32 internal constant SCOPE_BUY = keccak256("bip4444:marketplace:buy");
    bytes32 internal constant SCOPE_ALERTS = keccak256("bip4444:alerts:receive");

    uint256 internal constant MINT_FEE = 0.004 ether;

    event Inscribed(
        uint256 indexed inscriptionId, address indexed principal, bytes32 contentHash, string contentType, uint256 mintFeePaid
    );
    event Listed(uint256 indexed inscriptionId, address indexed seller, uint256 price);
    event Delisted(uint256 indexed inscriptionId, address indexed seller);
    event Sold(
        uint256 indexed inscriptionId, address indexed seller, address indexed buyer, uint256 price, uint256 protocolFee
    );

    function setUp() public {
        agentID = new MockAgentID();
        identity = new MockERC8004Identity();

        vm.prank(admin);
        gate = new BIPAgentIDGate(address(agentID), address(identity));
        vm.prank(admin);
        market = new BIPInscriptionMarketplace(address(gate), treasury);

        // alice, bob, carol hold Agent IDs; stranger and agent do not
        agentID.setBalance(alice, 1);
        agentID.setBalance(bob, 1);
        agentID.setBalance(carol, 1);

        vm.deal(alice, 10 ether);
        vm.deal(bob, 10 ether);
        vm.deal(carol, 10 ether);
    }

    function _register(address w) internal {
        vm.prank(w);
        gate.registerOperator();
    }

    function _inscribe(address w, uint256 n) internal returns (uint256) {
        vm.prank(w);
        return market.inscribe(bytes32(n), "text/plain", "ipfs://bip4444/test", 0);
    }

    function _mintFree(address w, uint256 count, uint256 startN) internal {
        for (uint256 i = 0; i < count; i++) {
            _inscribe(w, startN + i);
        }
    }

    // -------------------------------------------------------------------------
    // Constructor / configuration
    // -------------------------------------------------------------------------

    function test_ConstructorSetsConfig() public view {
        assertEq(address(market.gate()), address(gate));
        assertEq(market.treasury(), treasury);
        assertEq(market.owner(), admin);
        assertEq(market.freeMintQuota(), 44);
        assertEq(market.mintFee(), MINT_FEE);
        assertEq(market.feeBps(), 250);
        assertEq(market.totalInscriptions(), 0);
        assertEq(market.freeMintsRemaining(), 44);
        assertEq(market.mintFeeDue(), 0);
    }

    function test_ConstructorRevertsOnZero() public {
        vm.expectRevert(BIPInscriptionMarketplace.ZeroAddress.selector);
        new BIPInscriptionMarketplace(address(0), treasury);
        vm.expectRevert(BIPInscriptionMarketplace.ZeroAddress.selector);
        new BIPInscriptionMarketplace(address(gate), address(0));
    }

    // -------------------------------------------------------------------------
    // Authorization gates on inscribe
    // -------------------------------------------------------------------------

    function test_Inscribe_RevertsWithoutAgentID() public {
        // alice registers while holding an Agent ID, then loses it:
        // the live re-check must fail closed.
        _register(alice);
        agentID.setBalance(alice, 0);
        vm.prank(alice);
        vm.expectRevert(BIPInscriptionMarketplace.NoAgentID.selector);
        market.inscribe(bytes32(uint256(1)), "text/plain", "ipfs://x", 0);
    }

    function test_Inscribe_RevertsWhenNotRegistered() public {
        // stranger holds no Agent ID and no PASS registration
        vm.prank(stranger);
        vm.expectRevert(BIPInscriptionMarketplace.NotRegistered.selector);
        market.inscribe(bytes32(uint256(1)), "text/plain", "ipfs://x", 0);

        // alice holds an Agent ID but never registered with the gate
        vm.prank(alice);
        vm.expectRevert(BIPInscriptionMarketplace.NotRegistered.selector);
        market.inscribe(bytes32(uint256(1)), "text/plain", "ipfs://x", 0);
    }

    function test_Inscribe_RevertsWithWrongScopeCapability() public {
        _register(alice);
        vm.prank(alice);
        uint256 capId = gate.grantCapability(agent, SCOPE_ALERTS, uint64(block.timestamp + 1 days));

        vm.prank(agent);
        vm.expectRevert(BIPInscriptionMarketplace.WrongScope.selector);
        market.inscribe(bytes32(uint256(1)), "text/plain", "ipfs://x", capId);
    }

    function test_Inscribe_RevertsForNonDelegate() public {
        _register(alice);
        vm.prank(alice);
        uint256 capId = gate.grantCapability(agent, SCOPE_INSCRIBE, uint64(block.timestamp + 1 days));

        // bob is not the delegate of this capability
        vm.prank(bob);
        vm.expectRevert(BIPInscriptionMarketplace.NotDelegate.selector);
        market.inscribe(bytes32(uint256(1)), "text/plain", "ipfs://x", capId);
    }

    function test_Inscribe_RevertsWithRevokedCapability() public {
        _register(alice);
        vm.prank(alice);
        uint256 capId = gate.grantCapability(agent, SCOPE_INSCRIBE, uint64(block.timestamp + 1 days));
        vm.prank(alice);
        gate.revokeCapability(capId);

        vm.prank(agent);
        vm.expectRevert(BIPInscriptionMarketplace.NotAuthorized.selector);
        market.inscribe(bytes32(uint256(1)), "text/plain", "ipfs://x", capId);
    }

    function test_Inscribe_ExpiredCapabilityReverts() public {
        _register(alice);
        vm.prank(alice);
        uint256 capId = gate.grantCapability(agent, SCOPE_INSCRIBE, uint64(block.timestamp + 1 hours));

        vm.warp(block.timestamp + 2 hours);
        vm.prank(agent);
        vm.expectRevert(BIPInscriptionMarketplace.NotAuthorized.selector);
        market.inscribe(bytes32(uint256(1)), "text/plain", "ipfs://x", capId);
    }

    function test_Inscribe_ViaDelegate_OwnedByGrantor() public {
        _register(alice);
        vm.prank(alice);
        uint256 capId = gate.grantCapability(agent, SCOPE_INSCRIBE, uint64(block.timestamp + 1 days));

        vm.prank(agent);
        uint256 id = market.inscribe(bytes32(uint256(7)), "text/plain", "ipfs://agent-made", capId);

        // the principal (grantor) owns the inscription, not the delegate
        assertEq(market.ownerOfInscription(id), alice);
        (address creator,,,,) = market.inscriptionOf(id);
        assertEq(creator, alice);
    }

    // -------------------------------------------------------------------------
    // Free-mint rule — first 44 free, 0.004 BNB from #45
    // -------------------------------------------------------------------------

    function test_FreeMint_First44Free() public {
        _register(alice);
        _mintFree(alice, 44, 1);

        assertEq(market.totalInscriptions(), 44);
        assertEq(market.freeMintsRemaining(), 0);
        assertEq(market.mintFeeDue(), MINT_FEE);
        assertEq(treasury.balance, 0); // no fees collected inside the window
        assertEq(alice.balance, 10 ether); // and nothing was charged

        (address creator, address owner_, bytes32 hash,,) = market.inscriptionOf(44);
        assertEq(creator, alice);
        assertEq(owner_, alice);
        assertEq(hash, bytes32(uint256(44)));
    }

    function test_Mint45_RevertsWithoutFee() public {
        _register(alice);
        _mintFree(alice, 44, 1);

        vm.prank(alice);
        vm.expectRevert(BIPInscriptionMarketplace.InsufficientMintFee.selector);
        market.inscribe(bytes32(uint256(45)), "text/plain", "ipfs://x", 0);

        vm.prank(alice);
        vm.expectRevert(BIPInscriptionMarketplace.InsufficientMintFee.selector);
        market.inscribe{value: MINT_FEE - 1}(bytes32(uint256(45)), "text/plain", "ipfs://x", 0);
    }

    function test_Mint45_WithFee_ForwardsToTreasury_AndRefundsOverpay() public {
        _register(alice);
        _mintFree(alice, 44, 1);

        // #45 at exactly the fee
        vm.prank(alice);
        uint256 id45 = market.inscribe{value: MINT_FEE}(bytes32(uint256(45)), "text/plain", "ipfs://x", 0);
        assertEq(id45, 45);
        assertEq(treasury.balance, MINT_FEE);
        assertEq(alice.balance, 10 ether - MINT_FEE);

        // #46 overpaid: fee kept, excess refunded (documented behaviour)
        vm.prank(alice);
        uint256 id46 = market.inscribe{value: 0.01 ether}(bytes32(uint256(46)), "text/plain", "ipfs://x", 0);
        assertEq(id46, 46);
        assertEq(treasury.balance, 2 * MINT_FEE);
        assertEq(alice.balance, 10 ether - 2 * MINT_FEE);
    }

    function test_FreeMint_QuotaAndFeeAreOwnerConfigurable() public {
        _register(alice);
        vm.prank(admin);
        market.setFreeMintQuota(2);
        vm.prank(admin);
        market.setMintFee(0.001 ether);
        assertEq(market.mintFeeDue(), 0);

        _mintFree(alice, 2, 1);
        assertEq(market.mintFeeDue(), 0.001 ether);
        vm.prank(alice);
        market.inscribe{value: 0.001 ether}(bytes32(uint256(3)), "text/plain", "ipfs://x", 0);
        assertEq(treasury.balance, 0.001 ether);

        vm.prank(alice);
        vm.expectRevert(BIPInscriptionMarketplace.NotOwner.selector);
        market.setMintFee(0);
    }

    // -------------------------------------------------------------------------
    // List / buy / delist
    // -------------------------------------------------------------------------

    function test_ListBuy_HappyPath_FeeSplit() public {
        _register(alice);
        _register(bob);
        uint256 id = _inscribe(alice, 1);

        vm.prank(alice);
        vm.expectEmit(true, true, false, true);
        emit Listed(id, alice, 1 ether);
        market.list(id, 1 ether, 0);

        // escrowed while listed
        assertEq(market.ownerOfInscription(id), address(market));
        (address seller, uint256 price, bool active) = market.listingOf(id);
        assertEq(seller, alice);
        assertEq(price, 1 ether);
        assertTrue(active);

        vm.prank(bob);
        vm.expectEmit(true, true, true, true);
        emit Sold(id, alice, bob, 1 ether, 0.025 ether);
        market.buy{value: 1 ether}(id, 0);

        assertEq(market.ownerOfInscription(id), bob);
        // 2.5% protocol fee pushed to the treasury
        assertEq(treasury.balance, 0.025 ether);
        // 97.5% seller proceeds are pull-based
        assertEq(market.pendingWithdrawals(alice), 0.975 ether);

        uint256 before = alice.balance;
        vm.prank(alice);
        market.withdraw();
        assertEq(alice.balance, before + 0.975 ether);
        assertEq(market.pendingWithdrawals(alice), 0);
    }

    function test_Buy_DoubleBuyImpossible() public {
        _register(alice);
        _register(bob);
        _register(carol);
        uint256 id = _inscribe(alice, 1);
        vm.prank(alice);
        market.list(id, 1 ether, 0);

        vm.prank(bob);
        market.buy{value: 1 ether}(id, 0);

        vm.prank(carol);
        vm.expectRevert(BIPInscriptionMarketplace.NotListed.selector);
        market.buy{value: 1 ether}(id, 0);
    }

    function test_Delist_ReturnsInscription() public {
        _register(alice);
        _register(bob);
        uint256 id = _inscribe(alice, 1);
        vm.prank(alice);
        market.list(id, 1 ether, 0);
        assertEq(market.ownerOfInscription(id), address(market));

        vm.prank(alice);
        vm.expectEmit(true, true, false, true);
        emit Delisted(id, alice);
        market.delist(id, 0);

        assertEq(market.ownerOfInscription(id), alice);
        (,, bool active) = market.listingOf(id);
        assertFalse(active);

        vm.prank(bob);
        vm.expectRevert(BIPInscriptionMarketplace.NotListed.selector);
        market.buy{value: 1 ether}(id, 0);
    }

    function test_Buy_RevertsOnUnderpayAndSelfPurchase() public {
        _register(alice);
        _register(bob);
        uint256 id = _inscribe(alice, 1);
        vm.prank(alice);
        market.list(id, 1 ether, 0);

        vm.prank(bob);
        vm.expectRevert(BIPInscriptionMarketplace.InsufficientPayment.selector);
        market.buy{value: 0.5 ether}(id, 0);

        vm.prank(alice);
        vm.expectRevert(BIPInscriptionMarketplace.SelfPurchase.selector);
        market.buy{value: 1 ether}(id, 0);
    }

    function test_List_RevertsForNonOwnerAndDoubleList() public {
        _register(alice);
        _register(bob);
        uint256 id = _inscribe(alice, 1);

        vm.prank(bob);
        vm.expectRevert(BIPInscriptionMarketplace.NotInscriptionOwner.selector);
        market.list(id, 1 ether, 0);

        vm.prank(alice);
        market.list(id, 1 ether, 0);
        vm.prank(alice);
        vm.expectRevert(BIPInscriptionMarketplace.AlreadyListed.selector);
        market.list(id, 1 ether, 0);
    }

    function test_Buy_ViaDelegate_OwnedByGrantor() public {
        _register(alice);
        _register(bob);
        uint256 id = _inscribe(alice, 1);
        vm.prank(alice);
        market.list(id, 1 ether, 0);

        // bob's agent buys for bob: bob is the principal and new owner
        vm.prank(bob);
        uint256 capId = gate.grantCapability(agent, SCOPE_BUY, uint64(block.timestamp + 1 days));
        vm.deal(agent, 2 ether);
        vm.prank(agent);
        market.buy{value: 1 ether}(id, capId);
        assertEq(market.ownerOfInscription(id), bob);
    }

    // -------------------------------------------------------------------------
    // Frozen gate blocks actions
    // -------------------------------------------------------------------------

    function test_Frozen_BlocksSelfInscribe() public {
        _register(alice);
        vm.prank(alice);
        gate.freeze();

        vm.prank(alice);
        vm.expectRevert(BIPInscriptionMarketplace.GateFrozen.selector);
        market.inscribe(bytes32(uint256(1)), "text/plain", "ipfs://x", 0);
    }

    function test_Frozen_BlocksDelegateInscribe() public {
        _register(alice);
        vm.prank(alice);
        uint256 capId = gate.grantCapability(agent, SCOPE_INSCRIBE, uint64(block.timestamp + 7 days));

        vm.prank(alice);
        gate.freeze();

        vm.prank(agent);
        vm.expectRevert(BIPInscriptionMarketplace.NotAuthorized.selector);
        market.inscribe(bytes32(uint256(1)), "text/plain", "ipfs://x", capId);
    }

    // -------------------------------------------------------------------------
    // Transfers, withdrawals, admin
    // -------------------------------------------------------------------------

    function test_Transfer_UnlistedWorks_ListedBlocked() public {
        _register(alice);
        _register(bob);
        uint256 id = _inscribe(alice, 1);

        vm.prank(alice);
        market.transferInscription(id, bob);
        assertEq(market.ownerOfInscription(id), bob);

        uint256 id2 = _inscribe(alice, 2);
        vm.prank(alice);
        market.list(id2, 1 ether, 0);
        // escrowed: the seller no longer owns it, transfer must revert
        vm.prank(alice);
        vm.expectRevert(BIPInscriptionMarketplace.NotInscriptionOwner.selector);
        market.transferInscription(id2, bob);
    }

    function test_Withdraw_RevertsWhenEmpty() public {
        vm.prank(alice);
        vm.expectRevert(BIPInscriptionMarketplace.NothingToWithdraw.selector);
        market.withdraw();
    }

    function test_FeeBps_ZeroAllowed_AndCapEnforced() public {
        vm.prank(admin);
        vm.expectRevert(BIPInscriptionMarketplace.FeeTooHigh.selector);
        market.setFeeBps(1001);

        vm.prank(admin);
        market.setFeeBps(0);
        _register(alice);
        _register(bob);
        uint256 id = _inscribe(alice, 1);
        vm.prank(alice);
        market.list(id, 1 ether, 0);
        vm.prank(bob);
        market.buy{value: 1 ether}(id, 0);
        assertEq(treasury.balance, 0);
        assertEq(market.pendingWithdrawals(alice), 1 ether);
    }

    function test_Pause_BlocksInscribe_ButWithdrawStillWorks() public {
        _register(alice);
        _register(bob);
        uint256 id = _inscribe(alice, 1);
        vm.prank(alice);
        market.list(id, 1 ether, 0);
        vm.prank(bob);
        market.buy{value: 1 ether}(id, 0);
        assertEq(market.pendingWithdrawals(alice), 0.975 ether);

        vm.prank(admin);
        market.pause();
        vm.prank(alice);
        vm.expectRevert(BIPInscriptionMarketplace.PausedError.selector);
        market.inscribe(bytes32(uint256(2)), "text/plain", "ipfs://x", 0);

        // pull payments are never trapped by the pause
        vm.prank(alice);
        market.withdraw();
        assertEq(market.pendingWithdrawals(alice), 0);
    }
}
