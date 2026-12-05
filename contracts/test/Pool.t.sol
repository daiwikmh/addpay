// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Setup} from "./Setup.sol";
import {Pool} from "../src/Pool.sol";

contract PoolTest is Setup {
    function test_depositMintsSharesOneToOne() public {
        _deposit(50_000e6);
        assertEq(lp.balanceOf(lender), 50_000e6);
        assertEq(pool.shares(), 50_000e6);
        assertEq(pool.pricePerShare(), 1e6);
    }

    function test_withdrawReturnsAssets() public {
        _deposit(50_000e6);
        vm.startPrank(lender);
        lp.approve(address(pool), 20_000e6);
        pool.withdraw(20_000e6);
        vm.stopPrank();
        assertEq(usdc.balanceOf(lender), 70_000e6);
        assertEq(lp.totalSupply(), 30_000e6);
    }

    function test_withdrawRevertsWhenLent() public {
        _activeLoan();
        vm.startPrank(lender);
        lp.approve(address(pool), 50_000e6);
        vm.expectRevert(Pool.Insufficient.selector);
        pool.withdraw(50_000e6);
        vm.stopPrank();
    }

    function test_onlySweepCanFund() public {
        _deposit(1_000e6);
        vm.expectRevert(Pool.Unauthorized.selector);
        pool.fund(host, 1e6);
    }

    function test_priceRisesAfterPayout() public {
        uint256 id = _activeLoan();
        vm.prank(agent);
        sweep.payout(id, 8064e6);
        assertGt(pool.pricePerShare(), 1e6);
    }
}
