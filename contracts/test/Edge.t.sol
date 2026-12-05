// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Setup} from "./Setup.sol";
import {Pool} from "../src/Pool.sol";
import {Sweep} from "../src/Sweep.sol";

contract EdgeTest is Setup {
    function test_donationCannotStealDeposit() public {
        address attacker = makeAddr("attacker");
        usdc.mint(attacker, 10_000e6 + 1);
        vm.startPrank(attacker);
        usdc.approve(address(pool), 1);
        pool.deposit(1);
        usdc.transfer(address(pool), 10_000e6);
        vm.stopPrank();
        vm.startPrank(lender);
        usdc.approve(address(pool), 5_000e6);
        vm.expectRevert(Pool.ZeroShares.selector);
        pool.deposit(5_000e6);
        vm.stopPrank();
    }

    function test_depositAfterTotalLoss() public {
        _deposit(27_000e6);
        vm.prank(agent);
        uint256 id = sweep.offer(host, 8, 27_000e6, 11200, 5000, 6500);
        vm.prank(host);
        sweep.accept(id);
        vm.prank(agent);
        sweep.markDefault(id);
        assertEq(pool.totalAssets(), 0);
        _deposit(100e6);
        assertGt(lp.balanceOf(lender), 27_000e6);
    }

    function test_dustFinalPayoutCloses() public {
        uint256 id = _activeLoan();
        vm.startPrank(agent);
        for (uint256 i; i < 20; i++) sweep.payout(id, 3);
        (,,,,,, uint256 cap, uint256 repaid,) = sweep.loans(id);
        sweep.payout(id, 2 * (cap - repaid - 2));
        sweep.payout(id, 4);
        vm.stopPrank();
        (,,,, uint8 status,,,,) = sweep.loans(id);
        assertEq(status, sweep.CLOSED());
        assertEq(pool.outstanding(), 0);
    }

    function test_mintAboveInt64Reverts() public {
        uint256 big = uint256(uint64(type(int64).max)) + 1;
        usdc.mint(lender, big);
        vm.startPrank(lender);
        usdc.approve(address(pool), big);
        vm.expectRevert(Pool.TooLarge.selector);
        pool.deposit(big);
        vm.stopPrank();
    }
}
