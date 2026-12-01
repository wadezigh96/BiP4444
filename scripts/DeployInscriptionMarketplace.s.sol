// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script} from "forge-std/Script.sol";
import {console} from "forge-std/console.sol";
import {BIPInscriptionMarketplace} from "../contracts/src/BIPInscriptionMarketplace.sol";

/// @title Deploy BIPInscriptionMarketplace
/// @notice Foundry deployment script for the inscription marketplace
///         (BNB Smart Chain). Deploy AFTER BIPAgentIDGate — the
///         marketplace reads its PASS checks from the gate.
/// @dev Usage:
///   GATE_ADDRESS=<deployed gate> forge script \
///     scripts/DeployInscriptionMarketplace.s.sol:DeployInscriptionMarketplace \
///     --rpc-url $BSC_RPC_URL \
///     --private-key $DEPLOYER_PRIVATE_KEY \
///     --broadcast \
///     --verify
///
/// After deployment:
///   1. Verify the contract source on BscScan (hackathon requirement).
///   2. (Optional) transferOwnership to the Treasury Safe.
///   3. Set MARKETPLACE_ADDRESS in public/js/agent-id-gate.js and redeploy
///      the site.
///   4. Submit the deployed address in the hackathon submission form.
contract DeployInscriptionMarketplace is Script {
    // BIP4444-Treasury Safe (2-of-2) — receives mint fees + protocol fees
    address constant TREASURY = 0xFf265912c76342c8469cE18aB9DF0B2f37d9373c;

    function run() external {
        uint256 deployerPrivateKey = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address deployer = vm.addr(deployerPrivateKey);
        address gate = vm.envAddress("GATE_ADDRESS");

        vm.startBroadcast(deployerPrivateKey);

        BIPInscriptionMarketplace market = new BIPInscriptionMarketplace(gate, TREASURY);

        vm.stopBroadcast();

        console.log("BIPInscriptionMarketplace deployed at:", address(market));
        console.log("Owner:", deployer);
        console.log("Gate:", gate);
        console.log("Treasury:", TREASURY);
        console.log("Free mint quota:", market.freeMintQuota());
        console.log("Mint fee (wei):", market.mintFee());
        console.log("Protocol fee (bps):", market.feeBps());
    }
}
