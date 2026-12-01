// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BIPAgentIDGate} from "./BIPAgentIDGate.sol";

/// @title BIPInscriptionMarketplace
/// @notice Ordinals-style inscription marketplace for BIP4444 on BNB Smart
///         Chain, built for the Binance Agent ID Hackathon
///         (Binance Wallet x BNB Chain). It is the commerce layer that sits
///         behind the BIP4444 PASS:
///
///           User -> Binance Agentic Wallet (Agent ID, name.ai)
///                -> BIP4444 PASS (BIPAgentIDGate: identity, membership,
///                   verification, authorization)
///                -> this marketplace (inscribe / list / buy, on-chain)
///
/// @dev Authorization model — every state-changing action resolves an
///      acting PRINCIPAL through the gate and fails closed:
///      - capabilityId == 0: the caller acts as its own principal. It must
///        be a registered gate operator (active binding), must still hold
///        an Agent ID, and must not be frozen. This mirrors exactly the
///        root conditions `BIPAgentIDGate.isAuthorized` enforces on the
///        grantor side.
///      - capabilityId != 0: the caller is a DELEGATE (e.g. the operator's
///        Binance Agentic Wallet sub-agent) acting for the capability's
///        grantor. The marketplace reads the capability from the gate,
///        requires delegate == caller and an exact scope match, and then
///        requires `gate.isAuthorized(grantor, delegate, scope, id)` —
///        which re-checks Agent ID ownership, binding, freeze state,
///        expiry and revocation live, at call time. The inscription is
///        owned by the GRANTOR (the principal), never by the delegate.
///      Scopes: keccak256("bip4444:marketplace:inscribe" | ":list" | ":buy").
///
///      Inscriptions are a lean on-chain registry, NOT an ERC-721: this
///      repo's posture is dependency-free contracts (the gate imports only
///      its own interfaces), and an inscription here is a content record
///      (hash + type + payload reference) whose ownership is tracked and
///      transferable via `transferInscription`. An ERC-721 wrapper can be
///      layered on later without changing the authorization model.
///
///      Free-mint rule (Founding mechanic): the first `freeMintQuota`
///      inscriptions (default 44) are free. From inscription
///      `freeMintQuota + 1` onward, `inscribe` requires `mintFee`
///      (default 0.004 BNB), forwarded in full to the Treasury Safe.
///      Overpayment is REFUNDED to the caller (chosen over rejection so
///      agent wallets that always attach the fee are never bricked during
///      the free window); underpayment reverts.
///
///      Money handling:
///      - Listings ESCROW the inscription: while listed, its recorded
///        owner is this contract, so the seller cannot transfer or
///        double-list it. Delisting returns it; buying moves it to the
///        buyer's principal.
///      - Sale price splits at settlement: protocol fee (default 2.5%,
///        owner-configurable, 0 allowed, capped at 10%) is pushed to the
///        Treasury Safe — if that push fails it is credited to the
///        treasury's pull balance instead of reverting the sale.
///      - Seller proceeds are ALWAYS pull-based (`pendingWithdrawals` +
///        `withdraw()`), so a seller contract that rejects plain BNB
///        transfers can never block a sale.
///      - `withdraw()` is never paused: users can always pull their money.
///
///      Status: PRE-AUDIT artifact, same posture as the rest of BIP4444.
contract BIPInscriptionMarketplace {
    // -------------------------------------------------------------------------
    // Configuration
    // -------------------------------------------------------------------------
    /// @notice The BIP4444 PASS contract (BIPAgentIDGate on BSC).
    BIPAgentIDGate public immutable gate;

    /// @notice Default number of free inscriptions (the Founding window).
    uint256 public constant DEFAULT_FREE_MINT_QUOTA = 44;
    /// @notice Default mint fee once the free window is exhausted.
    uint256 public constant DEFAULT_MINT_FEE = 0.004 ether;
    /// @notice Default protocol fee on sales: 250 bps = 2.5%.
    uint256 public constant DEFAULT_FEE_BPS = 250;
    /// @notice Hard cap on the protocol fee: 1000 bps = 10%.
    uint256 public constant MAX_FEE_BPS = 1000;

    bytes32 public constant SCOPE_INSCRIBE = keccak256("bip4444:marketplace:inscribe");
    bytes32 public constant SCOPE_LIST = keccak256("bip4444:marketplace:list");
    bytes32 public constant SCOPE_BUY = keccak256("bip4444:marketplace:buy");

    // -------------------------------------------------------------------------
    // Storage
    // -------------------------------------------------------------------------
    struct Inscription {
        address creator;
        address owner;
        bytes32 contentHash;
        string contentType;
        string payloadURI;
    }

    struct Listing {
        address seller;
        uint256 price;
        bool active;
    }

    /// @dev inscriptionId => Inscription (ids start at 1)
    mapping(uint256 => Inscription) private _inscriptions;
    /// @dev inscriptionId => Listing
    mapping(uint256 => Listing) private _listings;

    /// @notice Total inscriptions ever created (drives the free-mint rule).
    uint256 public totalInscriptions;

    /// @notice Pull balances (seller proceeds, treasury fee fallback, in wei).
    mapping(address => uint256) public pendingWithdrawals;

    /// @notice Inscriptions numbered <= this are free to mint.
    uint256 public freeMintQuota;
    /// @notice Mint fee in wei, charged from inscription freeMintQuota + 1.
    uint256 public mintFee;
    /// @notice Protocol fee on sales, in basis points.
    uint256 public feeBps;
    /// @notice Receives mint fees and the protocol fee (Treasury Safe).
    address public treasury;

    address public owner;
    bool public paused;

    uint256 private _locked = 1;

    // -------------------------------------------------------------------------
    // Events — every transition is an event so hackathon interaction
    // counting (Pioneer track) sees real Agent ID activity on-chain.
    // -------------------------------------------------------------------------
    event Inscribed(
        uint256 indexed inscriptionId, address indexed principal, bytes32 contentHash, string contentType, uint256 mintFeePaid
    );
    event Listed(uint256 indexed inscriptionId, address indexed seller, uint256 price);
    event Delisted(uint256 indexed inscriptionId, address indexed seller);
    event Sold(
        uint256 indexed inscriptionId, address indexed seller, address indexed buyer, uint256 price, uint256 protocolFee
    );
    event Transferred(uint256 indexed inscriptionId, address indexed from, address indexed to);
    event Withdrawn(address indexed account, uint256 amount);
    event MintFeeForwarded(address indexed treasury, uint256 amount);
    event ProtocolFeeCredited(address indexed treasury, uint256 amount);
    event FeeBpsUpdated(uint256 newFeeBps);
    event TreasuryUpdated(address indexed newTreasury);
    event FreeMintQuotaUpdated(uint256 newQuota);
    event MintFeeUpdated(uint256 newMintFee);
    event Paused(address account);
    event Unpaused(address account);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    // -------------------------------------------------------------------------
    // Errors
    // -------------------------------------------------------------------------
    error NotOwner();
    error PausedError();
    error NotPausedError();
    error ZeroAddress();
    error ReentrancyError();
    error NotRegistered();
    error GateFrozen();
    error NoAgentID();
    error NotDelegate();
    error WrongScope();
    error NotAuthorized();
    error InsufficientMintFee();
    error TransferFailed();
    error UnknownInscription();
    error NotInscriptionOwner();
    error AlreadyListed();
    error NotListed();
    error PriceZero();
    error NotSeller();
    error SelfPurchase();
    error InsufficientPayment();
    error FeeTooHigh();
    error NothingToWithdraw();
    error InvalidRecipient();

    // -------------------------------------------------------------------------
    // Modifiers
    // -------------------------------------------------------------------------
    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert PausedError();
        _;
    }

    modifier nonReentrant() {
        if (_locked != 1) revert ReentrancyError();
        _locked = 2;
        _;
        _locked = 1;
    }

    // -------------------------------------------------------------------------
    // Constructor
    // -------------------------------------------------------------------------
    constructor(address gate_, address treasury_) {
        if (gate_ == address(0) || treasury_ == address(0)) revert ZeroAddress();
        gate = BIPAgentIDGate(gate_);
        treasury = treasury_;
        freeMintQuota = DEFAULT_FREE_MINT_QUOTA;
        mintFee = DEFAULT_MINT_FEE;
        feeBps = DEFAULT_FEE_BPS;
        owner = msg.sender;
    }

    // -------------------------------------------------------------------------
    // Views
    // -------------------------------------------------------------------------
    function inscriptionOf(uint256 inscriptionId)
        external
        view
        returns (address creator, address owner_, bytes32 contentHash, string memory contentType, string memory payloadURI)
    {
        Inscription storage i = _inscriptions[inscriptionId];
        if (i.creator == address(0)) revert UnknownInscription();
        return (i.creator, i.owner, i.contentHash, i.contentType, i.payloadURI);
    }

    function listingOf(uint256 inscriptionId) external view returns (address seller, uint256 price, bool active) {
        Listing storage l = _listings[inscriptionId];
        return (l.seller, l.price, l.active);
    }

    function ownerOfInscription(uint256 inscriptionId) external view returns (address) {
        Inscription storage i = _inscriptions[inscriptionId];
        if (i.creator == address(0)) revert UnknownInscription();
        return i.owner;
    }

    /// @notice Free inscriptions still available under the Founding rule.
    function freeMintsRemaining() public view returns (uint256) {
        if (totalInscriptions >= freeMintQuota) return 0;
        return freeMintQuota - totalInscriptions;
    }

    /// @notice Mint fee due for the NEXT inscription (0 inside the free window).
    function mintFeeDue() public view returns (uint256) {
        return freeMintsRemaining() > 0 ? 0 : mintFee;
    }

    /// @notice True if `wallet` currently holds a BIP4444 PASS: an Agent ID,
    ///         an active gate registration, and no freeze.
    function holdsPass(address wallet) public view returns (bool) {
        return gate.hasAgentID(wallet) && gate.isRegistered(wallet) && !gate.isFrozen(wallet);
    }

    // -------------------------------------------------------------------------
    // Authorization — resolve the acting principal through the gate
    // -------------------------------------------------------------------------
    function _resolvePrincipal(bytes32 scope, uint256 capabilityId) internal view returns (address principal) {
        if (capabilityId == 0) {
            // Operator acting for itself: same root conditions isAuthorized
            // enforces on a grantor — registered, Agent ID held, not frozen.
            principal = msg.sender;
            if (!gate.isRegistered(principal)) revert NotRegistered();
            if (gate.isFrozen(principal)) revert GateFrozen();
            if (!gate.hasAgentID(principal)) revert NoAgentID();
        } else {
            // Delegate acting for a grantor via a gate capability.
            // capabilityOf reverts UnknownCapability for unknown ids
            // (fail-closed, propagated on purpose).
            (address grantor, address delegate, bytes32 capScope,,,) = gate.capabilityOf(capabilityId);
            if (delegate != msg.sender) revert NotDelegate();
            if (capScope != scope) revert WrongScope();
            if (!gate.isAuthorized(grantor, delegate, scope, capabilityId)) revert NotAuthorized();
            principal = grantor;
        }
    }

    // -------------------------------------------------------------------------
    // Inscribe
    // -------------------------------------------------------------------------
    /// @notice Create an inscription owned by your principal.
    /// @dev Inscriptions #1..freeMintQuota are free; from #freeMintQuota+1
    ///      the call must carry at least `mintFee`, forwarded in full to
    ///      the treasury. Any overpayment is refunded to the caller.
    /// @param capabilityId 0 to act as your own principal, or a gate
    ///        capability id with scope bip4444:marketplace:inscribe.
    function inscribe(bytes32 contentHash, string calldata contentType, string calldata payloadURI, uint256 capabilityId)
        external
        payable
        nonReentrant
        whenNotPaused
        returns (uint256 inscriptionId)
    {
        address principal = _resolvePrincipal(SCOPE_INSCRIBE, capabilityId);

        uint256 feeDue = mintFeeDue();
        if (msg.value < feeDue) revert InsufficientMintFee();

        inscriptionId = ++totalInscriptions;
        _inscriptions[inscriptionId] = Inscription({
            creator: principal,
            owner: principal,
            contentHash: contentHash,
            contentType: contentType,
            payloadURI: payloadURI
        });

        // Events precede the value transfers; a failed transfer reverts
        // the whole call, which erases them — they can never be faked.
        emit Inscribed(inscriptionId, principal, contentHash, contentType, feeDue);
        if (feeDue > 0) {
            emit MintFeeForwarded(treasury, feeDue);
            (bool ok,) = treasury.call{value: feeDue}("");
            if (!ok) revert TransferFailed();
        }
        if (msg.value > feeDue) {
            (bool ok,) = msg.sender.call{value: msg.value - feeDue}("");
            if (!ok) revert TransferFailed();
        }
    }

    // -------------------------------------------------------------------------
    // List / delist / buy — escrowed listings, BNB settlement
    // -------------------------------------------------------------------------
    /// @notice List an inscription for sale. While listed, the inscription
    ///         is escrowed by this contract (its recorded owner becomes
    ///         the marketplace) so it cannot be moved or double-listed.
    function list(uint256 inscriptionId, uint256 price, uint256 capabilityId) external whenNotPaused {
        address principal = _resolvePrincipal(SCOPE_LIST, capabilityId);
        Inscription storage i = _inscriptions[inscriptionId];
        if (i.creator == address(0)) revert UnknownInscription();
        if (_listings[inscriptionId].active) revert AlreadyListed();
        if (i.owner != principal) revert NotInscriptionOwner();
        if (price == 0) revert PriceZero();

        i.owner = address(this); // escrow
        _listings[inscriptionId] = Listing({seller: principal, price: price, active: true});

        emit Listed(inscriptionId, principal, price);
    }

    /// @notice Cancel your listing; the escrowed inscription returns to you.
    function delist(uint256 inscriptionId, uint256 capabilityId) external whenNotPaused {
        address principal = _resolvePrincipal(SCOPE_LIST, capabilityId);
        Listing storage l = _listings[inscriptionId];
        if (!l.active) revert NotListed();
        if (l.seller != principal) revert NotSeller();

        delete _listings[inscriptionId];
        _inscriptions[inscriptionId].owner = principal;

        emit Delisted(inscriptionId, principal);
    }

    /// @notice Buy a listed inscription. Pays the listing price (overpayment
    ///         refunded); the protocol fee goes to the treasury and the
    ///         seller's proceeds are credited to their pull balance.
    function buy(uint256 inscriptionId, uint256 capabilityId) external payable nonReentrant whenNotPaused {
        address buyer = _resolvePrincipal(SCOPE_BUY, capabilityId);
        Listing storage l = _listings[inscriptionId];
        if (!l.active) revert NotListed();
        if (l.seller == buyer) revert SelfPurchase();
        if (msg.value < l.price) revert InsufficientPayment();

        address seller = l.seller;
        uint256 price = l.price;
        uint256 fee = (price * feeBps) / 10_000;
        uint256 proceeds = price - fee;

        // Effects first: the listing dies and ownership moves before any
        // value leaves this contract, so a second buy can never settle.
        delete _listings[inscriptionId];
        _inscriptions[inscriptionId].owner = buyer;
        emit Sold(inscriptionId, seller, buyer, price, fee);

        if (fee > 0) {
            (bool ok,) = treasury.call{value: fee}("");
            if (!ok) {
                // Pull fallback: never let a treasury hiccup block a sale.
                pendingWithdrawals[treasury] += fee;
                emit ProtocolFeeCredited(treasury, fee);
            }
        }
        if (proceeds > 0) {
            pendingWithdrawals[seller] += proceeds;
        }
        if (msg.value > price) {
            (bool ok,) = msg.sender.call{value: msg.value - price}("");
            if (!ok) revert TransferFailed();
        }
    }

    /// @notice Transfer an unlisted inscription you own to another wallet.
    /// @dev Caller must hold a PASS directly (operator path). Listed
    ///      inscriptions are escrowed (owner = this contract) and cannot
    ///      be transferred until delisted.
    function transferInscription(uint256 inscriptionId, address to) external whenNotPaused {
        Inscription storage i = _inscriptions[inscriptionId];
        if (i.creator == address(0)) revert UnknownInscription();
        if (i.owner != msg.sender) revert NotInscriptionOwner();
        if (!holdsPass(msg.sender)) revert NotAuthorized();
        if (to == address(0) || to == address(this)) revert InvalidRecipient();

        i.owner = to;
        emit Transferred(inscriptionId, msg.sender, to);
    }

    // -------------------------------------------------------------------------
    // Pull payments
    // -------------------------------------------------------------------------
    /// @notice Withdraw your pull balance (seller proceeds / fee fallback).
    /// @dev Never paused: users can always pull their own money out.
    function withdraw() external nonReentrant {
        uint256 amount = pendingWithdrawals[msg.sender];
        if (amount == 0) revert NothingToWithdraw();
        pendingWithdrawals[msg.sender] = 0;
        (bool ok,) = msg.sender.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit Withdrawn(msg.sender, amount);
    }

    // -------------------------------------------------------------------------
    // Admin — owner-configurable economics + pause (disclosed, minimal)
    // -------------------------------------------------------------------------
    function setFeeBps(uint256 newFeeBps) external onlyOwner {
        if (newFeeBps > MAX_FEE_BPS) revert FeeTooHigh();
        feeBps = newFeeBps;
        emit FeeBpsUpdated(newFeeBps);
    }

    function setTreasury(address newTreasury) external onlyOwner {
        if (newTreasury == address(0)) revert ZeroAddress();
        treasury = newTreasury;
        emit TreasuryUpdated(newTreasury);
    }

    function setFreeMintQuota(uint256 newQuota) external onlyOwner {
        freeMintQuota = newQuota;
        emit FreeMintQuotaUpdated(newQuota);
    }

    function setMintFee(uint256 newMintFee) external onlyOwner {
        mintFee = newMintFee;
        emit MintFeeUpdated(newMintFee);
    }

    function pause() external onlyOwner {
        if (paused) revert PausedError();
        paused = true;
        emit Paused(msg.sender);
    }

    function unpause() external onlyOwner {
        if (!paused) revert NotPausedError();
        paused = false;
        emit Unpaused(msg.sender);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        address previous = owner;
        owner = newOwner;
        emit OwnershipTransferred(previous, newOwner);
    }
}
