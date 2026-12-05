// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Pool} from "../src/Pool.sol";
import {Sweep} from "../src/Sweep.sol";
import {MockHTS, MockToken} from "./Mocks.sol";

abstract contract Setup is Test {
    MockToken internal usdc;
    MockToken internal lp;
    Pool internal pool;
    Sweep internal sweep;
    address internal agent = makeAddr("agent");
    address internal lender = makeAddr("lender");
    address internal host = makeAddr("host");
    address internal treasury = makeAddr("treasury");

    function setUp() public virtual {
        vm.etch(address(0x167), address(new MockHTS()).code);
        usdc = new MockToken(address(this), address(this));
        usdc.mint(lender, 100_000e6);
        usdc.mint(agent, 1_000_000e6);
        pool = new Pool(address(usdc), treasury);
        pool.init{value: 1}();
        lp = MockToken(pool.rfLP());
        sweep = new Sweep(address(pool), address(usdc), agent);
        pool.setSweep(address(sweep));
        vm.prank(agent);
        usdc.approve(address(sweep), type(uint256).max);
    }

    function _deposit(uint256 amount) internal {
        vm.startPrank(lender);
        usdc.approve(address(pool), amount);
        pool.deposit(amount);
        vm.stopPrank();
    }

    function _activeLoan() internal returns (uint256 id) {
        _deposit(50_000e6);
        vm.prank(agent);
        id = sweep.offer(host, 8, 27_000e6, 11200, 5000, 6500);
        vm.prank(host);
        sweep.accept(id);
    }
}
