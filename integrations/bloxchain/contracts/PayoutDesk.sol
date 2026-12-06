// SPDX-License-Identifier: MIT
pragma solidity 0.8.35;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

contract PayoutDesk {
    using SafeERC20 for IERC20;

    uint256 public constant WITHDRAW_LIMIT = 500e6;

    IERC20 public immutable usdc;
    address public immutable account;

    event Withdrawn(address indexed agent, uint256 amount);

    error NotAccount();
    error AboveLimit();
    error WithinLimit();

    constructor(IERC20 usdc_, address account_) {
        usdc = usdc_;
        account = account_;
    }

    modifier onlyAccount() {
        if (msg.sender != account) revert NotAccount();
        _;
    }

    function withdraw(address agent, uint256 amount) external onlyAccount {
        if (amount > WITHDRAW_LIMIT) revert AboveLimit();
        _withdraw(agent, amount);
    }

    function withdrawLarge(address agent, uint256 amount) external onlyAccount {
        if (amount <= WITHDRAW_LIMIT) revert WithinLimit();
        _withdraw(agent, amount);
    }

    function _withdraw(address agent, uint256 amount) private {
        usdc.safeTransfer(agent, amount);
        emit Withdrawn(agent, amount);
    }
}
