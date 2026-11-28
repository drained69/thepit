// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

import {FHE, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title Embers: ThePit's confidential game currency
/// @notice An ERC-7984 token (OpenZeppelin Confidential Contracts on Zama FHEVM): every balance and every
///         transfer amount is encrypted. Spend it on scouting, stake it on a descent.
contract Embers is ERC7984, ZamaEthereumConfig, Ownable {
    /// @notice Embers anyone can claim once from the faucet.
    uint64 public constant FAUCET_AMOUNT = 100;

    mapping(address account => bool claimed) public hasClaimed;

    error AlreadyClaimed();

    constructor(address owner_) ERC7984("Embers", "EMB", "") Ownable(owner_) {}

    /// @notice Whole embers, no fractions.
    function decimals() public pure override returns (uint8) {
        return 0;
    }

    /// @notice Claim FAUCET_AMOUNT embers, once per address.
    function claim() external {
        if (hasClaimed[msg.sender]) revert AlreadyClaimed();
        hasClaimed[msg.sender] = true;
        _mint(msg.sender, FHE.asEuint64(FAUCET_AMOUNT));
    }

    /// @notice Owner mint, used to fund the pit's bankroll for stake payouts.
    function mint(address to, uint64 amount) external onlyOwner {
        _mint(to, FHE.asEuint64(amount));
    }
}
