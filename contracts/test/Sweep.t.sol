// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Setup} from "./Setup.sol";
import {Sweep} from "../src/Sweep.sol";
import {Pool} from "../src/Pool.sol";

contract SweepTest is Setup {
    function _offer(uint256 advance, uint256 capBps, uint16 holdback, uint16 maxHoldback) internal {
        vm.prank(agent);
        sweep.offer(host, 8, advance, capBps, holdback, maxHoldback);
    }

    function test_offerBounds() public {
        vm.expectRevert(Sweep.OutOfBounds.selector);
        _offer(27_000e6, 11200, 1999, 6500);
        vm.expectRevert(Sweep.OutOfBounds.selector);
        _offer(27_000e6, 11200, 7001, 7001);
        vm.expectRevert(Sweep.OutOfBounds.selector);
        _offer(27_000e6, 12501, 5000, 6500);
        vm.expectRevert(Sweep.OutOfBounds.selector);
        _offer(40_001e6, 11200, 5000, 6500);
    }

    function test_offerOnlyAgent() public {
        vm.expectRevert(Sweep.Unauthorized.selector);
        sweep.offer(host, 8, 27_000e6, 11200, 5000, 6500);
    }

    function test_acceptFundsHost() public {
        _activeLoan();
        assertEq(usdc.balanceOf(host), 27_000e6);
        assertEq(pool.outstanding(), 27_000e6);
    }

    function test_payoutSplitsExactly() public {
        uint256 id = _activeLoan();
        vm.prank(agent);
        sweep.payout(id, 8064e6);
        assertEq(usdc.balanceOf(host), 27_000e6 + 4032e6);
        assertEq(usdc.balanceOf(address(pool)), 23_000e6 + 4032e6 - 8.64e6);
        assertEq(sweep.getLoan(id).repaid, 4032e6);
    }

    function test_protocolFeeOnYieldGoesToTreasury() public {
        uint256 id = _activeLoan();
        uint256 assetsBefore = pool.totalAssets();
        vm.prank(agent);
        sweep.payout(id, 8064e6);
        assertEq(usdc.balanceOf(treasury), 8.64e6);
        assertEq(pool.reserve(), 43.2e6);
        assertEq(pool.totalAssets() - assetsBefore, 380.16e6);
    }

    function test_zeroTreasuryReverts() public {
        vm.expectRevert(Pool.ZeroTreasury.selector);
        new Pool(address(usdc), address(0));
    }

    function test_finalPayoutClampsAndCloses() public {
        uint256 id = _activeLoan();
        vm.startPrank(agent);
        for (uint256 i = 0; i < 8; i++) sweep.payout(id, 8064e6);
        vm.stopPrank();
        Sweep.Loan memory loan = sweep.getLoan(id);
        assertEq(loan.repaid, 30_240e6);
        assertEq(loan.principalRepaid, 27_000e6);
        assertEq(loan.status, 2);
        assertEq(pool.outstanding(), 0);
    }

    function test_closedPaysHostInFull() public {
        uint256 id = _activeLoan();
        vm.startPrank(agent);
        for (uint256 i = 0; i < 8; i++) sweep.payout(id, 8064e6);
        uint256 before = usdc.balanceOf(host);
        sweep.payout(id, 8064e6);
        vm.stopPrank();
        assertEq(usdc.balanceOf(host), before + 8064e6);
    }

    function test_setHoldbackRespectsLoanMax() public {
        uint256 id = _activeLoan();
        vm.startPrank(agent);
        vm.expectRevert(Sweep.OutOfBounds.selector);
        sweep.setHoldback(id, 6501);
        sweep.setHoldback(id, 6500);
        vm.stopPrank();
        assertEq(sweep.getLoan(id).holdbackBps, 6500);
    }

    function test_defaultUsesReserveFirst() public {
        uint256 id = _activeLoan();
        vm.startPrank(agent);
        sweep.payout(id, 8064e6);
        uint256 reserveBefore = pool.reserve();
        assertGt(reserveBefore, 0);
        sweep.markDefault(id);
        vm.stopPrank();
        assertEq(pool.reserve(), 0);
        assertEq(pool.outstanding(), 0);
        assertEq(sweep.getLoan(id).status, 3);
    }
}
