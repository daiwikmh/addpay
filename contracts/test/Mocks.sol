// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IHederaTokenService} from "hedera-forking/IHederaTokenService.sol";

contract MockToken {
    address public immutable minter;
    address public immutable treasury;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    constructor(address minter_, address treasury_) {
        minter = minter_;
        treasury = treasury_;
    }

    function mint(address to, uint256 amount) external {
        require(msg.sender == minter, "minter");
        balanceOf[to] += amount;
        totalSupply += amount;
    }

    function burn(address from, uint256 amount) external {
        require(msg.sender == minter, "minter");
        balanceOf[from] -= amount;
        totalSupply -= amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

contract MockHTS {
    int64 private constant SUCCESS = 22;

    function associateToken(address, address) external pure returns (int64) {
        return SUCCESS;
    }

    function createFungibleToken(IHederaTokenService.HederaToken memory token, int64, int32)
        external
        payable
        returns (int64, address)
    {
        require(msg.value > 0, "HTS: must send HBARs");
        return (SUCCESS, address(new MockToken(address(this), token.treasury)));
    }

    function mintToken(address token, int64 amount, bytes[] memory) external returns (int64, int64, int64[] memory) {
        MockToken(token).mint(MockToken(token).treasury(), uint256(uint64(amount)));
        return (SUCCESS, int64(uint64(MockToken(token).totalSupply())), new int64[](0));
    }

    function burnToken(address token, int64 amount, int64[] memory) external returns (int64, int64) {
        MockToken(token).burn(MockToken(token).treasury(), uint256(uint64(amount)));
        return (SUCCESS, int64(uint64(MockToken(token).totalSupply())));
    }
}
