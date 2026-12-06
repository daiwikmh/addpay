// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {TestUSDC} from "../src/TestUSDC.sol";

contract TestUSDCTest is Test {
    TestUSDC internal token;
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");

    function setUp() public {
        token = new TestUSDC();
    }

    function test_metadata() public view {
        assertEq(token.name(), "AddPay Test USDC");
        assertEq(token.symbol(), "tUSDC");
        assertEq(token.decimals(), 6);
        assertEq(token.owner(), address(this));
    }

    function test_mintOnlyOwner() public {
        token.mint(alice, 5e6);
        assertEq(token.balanceOf(alice), 5e6);
        assertEq(token.totalSupply(), 5e6);
        vm.prank(alice);
        vm.expectRevert(TestUSDC.Unauthorized.selector);
        token.mint(alice, 1);
    }

    function test_transferFromSpendsAllowance() public {
        token.mint(alice, 5e6);
        vm.prank(alice);
        token.approve(bob, 3e6);
        vm.prank(bob);
        assertTrue(token.transferFrom(alice, bob, 2e6));
        assertEq(token.balanceOf(bob), 2e6);
        assertEq(token.allowance(alice, bob), 1e6);
        vm.prank(bob);
        vm.expectRevert();
        token.transferFrom(alice, bob, 2e6);
    }
}
