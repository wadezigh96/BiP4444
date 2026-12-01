// BIP4444 — Agent ID Gate demo client
// Talks to the live SPACE ID Agent ID contract on BSC for ownership checks,
// and to BIPAgentIDGate once it is deployed.
//
// After deploying the gate (scripts/DeployAgentIDGate.s.sol), paste the
// deployed address into GATE_ADDRESS below and redeploy the site.

import { ethers } from "https://cdn.jsdelivr.net/npm/ethers@6.13.4/+esm";

export const AGENT_ID_ADDRESS = "0x60b9262456de011f7d15a54cdd8c48baaa8b022f";
export const ERC8004_ADDRESS = "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432";
export const GATE_ADDRESS = ""; // <-- set after deployment
export const MARKETPLACE_ADDRESS = ""; // <-- set after deployment (see scripts/DeployInscriptionMarketplace.s.sol)
export const BSC_CHAIN_ID = 56;
export const BSC_RPC = "https://bsc-dataseed.binance.org";

const AGENT_ID_ABI = ["function balanceOf(address owner) view returns (uint256)"];
const GATE_ABI = [
  "function hasAgentID(address wallet) view returns (bool)",
  "function isRegistered(address wallet) view returns (bool)",
  "function uniqueAgentIDInteractors() view returns (uint256)",
  "function totalCapabilityGrants() view returns (uint256)",
  "function registerOperator()",
  "function registerAgent(uint256 erc8004AgentId)",
  "function foundingCount() view returns (uint256)",
  "function isFounding(address wallet) view returns (bool)",
  "function foundingSeatOf(address wallet) view returns (uint256)",
  "function setGuardian(address guardian)",
  "function freeze()",
  "function unfreeze()",
  "function isFrozen(address operator) view returns (bool)",
  "function grantCapability(address delegate, bytes32 scope, uint64 expiresAt) returns (uint256)",
  "function isAuthorized(address grantor, address delegate, bytes32 scope, uint256 capabilityId) view returns (bool)",
  "function capabilityOf(uint256 capabilityId) view returns (address grantor, address delegate, bytes32 scope, uint64 expiresAt, bool revoked, uint256 parentId)",
  "event CapabilityGranted(uint256 indexed capabilityId, address indexed grantor, address indexed delegate, bytes32 scope, uint64 expiresAt)",
  "event CapabilityRevoked(uint256 indexed capabilityId, address indexed grantor)",
];

export function readProvider() {
  return new ethers.JsonRpcProvider(BSC_RPC);
}

export function agentIDContract(providerOrSigner) {
  return new ethers.Contract(AGENT_ID_ADDRESS, AGENT_ID_ABI, providerOrSigner);
}

export function gateContract(providerOrSigner) {
  if (!GATE_ADDRESS) return null;
  return new ethers.Contract(GATE_ADDRESS, GATE_ABI, providerOrSigner);
}

/// Check Agent ID ownership for any address — read-only, no wallet needed.
export async function checkAgentID(address) {
  if (!ethers.isAddress(address)) throw new Error("Invalid address");
  const bal = await agentIDContract(readProvider()).balanceOf(address);
  return bal > 0n;
}

/// Connect the user's wallet and make sure it is on BSC mainnet.
/// Uses the wallet's own confirmation UI for every transaction — this demo
/// never signs anything without the user pressing a button.
export async function connectWallet() {
  if (!window.ethereum) throw new Error("No wallet found. Open this page in Binance Wallet or a browser with a Web3 wallet.");
  const provider = new ethers.BrowserProvider(window.ethereum);
  await provider.send("eth_requestAccounts", []);
  const network = await provider.getNetwork();
  if (Number(network.chainId) !== BSC_CHAIN_ID) {
    await provider.send("wallet_switchEthereumChain", [{ chainId: "0x38" }]);
  }
  const signer = await provider.getSigner();
  return { provider, signer, address: await signer.getAddress() };
}

export function scopeFromLabel(label) {
  // Convention: keccak256("domain:action"), e.g. "bip4444:alerts:receive"
  return ethers.id(label.trim());
}

// ---------------------------------------------------------------------------
// Inscription Marketplace — sits behind the gate (the BIP4444 PASS).
// Every write resolves its principal through the gate on-chain: capabilityId
// 0 = act as your own registered operator; a capability id = act as a
// delegate for its grantor. The demo uses the operator path (0).
// ---------------------------------------------------------------------------

export const MARKETPLACE_SCOPES = {
  inscribe: "bip4444:marketplace:inscribe",
  list: "bip4444:marketplace:list",
  buy: "bip4444:marketplace:buy",
};

const MARKETPLACE_ABI = [
  "function totalInscriptions() view returns (uint256)",
  "function freeMintQuota() view returns (uint256)",
  "function freeMintsRemaining() view returns (uint256)",
  "function mintFee() view returns (uint256)",
  "function mintFeeDue() view returns (uint256)",
  "function feeBps() view returns (uint256)",
  "function holdsPass(address wallet) view returns (bool)",
  "function inscriptionOf(uint256 inscriptionId) view returns (address creator, address owner, bytes32 contentHash, string contentType, string payloadURI)",
  "function listingOf(uint256 inscriptionId) view returns (address seller, uint256 price, bool active)",
  "function ownerOfInscription(uint256 inscriptionId) view returns (address)",
  "function pendingWithdrawals(address account) view returns (uint256)",
  "function inscribe(bytes32 contentHash, string contentType, string payloadURI, uint256 capabilityId) payable returns (uint256)",
  "function list(uint256 inscriptionId, uint256 price, uint256 capabilityId)",
  "function delist(uint256 inscriptionId, uint256 capabilityId)",
  "function buy(uint256 inscriptionId, uint256 capabilityId) payable",
  "function withdraw()",
  "event Inscribed(uint256 indexed inscriptionId, address indexed principal, bytes32 contentHash, string contentType, uint256 mintFeePaid)",
  "event Listed(uint256 indexed inscriptionId, address indexed seller, uint256 price)",
  "event Delisted(uint256 indexed inscriptionId, address indexed seller)",
  "event Sold(uint256 indexed inscriptionId, address indexed seller, address indexed buyer, uint256 price, uint256 protocolFee)",
];

/// Human-readable label for a scope hash. Scopes are keccak256("domain:action");
/// only scopes this client knows are labelled — anything else is shown as the
/// raw hash rather than guessed at.
const KNOWN_SCOPES = {
  ...Object.fromEntries(Object.values(MARKETPLACE_SCOPES).map((label) => [ethers.id(label), label])),
  [ethers.id("bip4444:alerts:receive")]: "bip4444:alerts:receive",
};

export function scopeLabel(scopeHash) {
  return KNOWN_SCOPES[String(scopeHash).toLowerCase()] || null;
}

export function marketplaceContract(providerOrSigner) {
  if (!MARKETPLACE_ADDRESS) return null;
  return new ethers.Contract(MARKETPLACE_ADDRESS, MARKETPLACE_ABI, providerOrSigner);
}

/// Content hash for an inscription, computed client-side from its text.
/// The chain stores the hash; the payload itself lives at the payload URI.
export function contentHashFromText(text) {
  return ethers.keccak256(ethers.toUtf8Bytes(text));
}

export function formatBNB(wei) {
  return ethers.formatEther(wei);
}

export function parseBNB(bnb) {
  return ethers.parseEther(String(bnb).trim());
}
