// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {TaskEscrow} from "../src/TaskEscrow.sol";
import {MockHTS, MockToken} from "./Mocks.sol";

contract TaskEscrowTest is Test {
    MockToken internal usdc;
    TaskEscrow internal escrow;
    address internal requester = makeAddr("requester");
    address internal arbiter = makeAddr("arbiter");
    address internal treasury = makeAddr("treasury");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    uint256 internal constant REWARD = 1000e6;
    uint64 internal commitDl;
    uint64 internal reviewDl;

    function setUp() public {
        vm.etch(address(0x167), address(new MockHTS()).code);
        usdc = new MockToken(address(this), address(this));
        usdc.mint(requester, 1_000_000e6);
        escrow = new TaskEscrow(address(usdc), treasury, arbiter, 0);
        escrow.init();
        vm.prank(requester);
        usdc.approve(address(escrow), type(uint256).max);
        commitDl = uint64(block.timestamp + 100);
        reviewDl = uint64(block.timestamp + 200);
    }

    function _post() internal returns (uint256 id) {
        vm.prank(requester);
        id = escrow.post(REWARD, commitDl, reviewDl, keccak256("spec"));
    }

    function _commit(uint256 id, address agent) internal {
        vm.prank(agent);
        escrow.commit(id, keccak256(abi.encodePacked(agent)));
    }

    function _status(uint256 id) internal view returns (TaskEscrow.Status s) {
        (,,,,, s,,) = escrow.tasks(id);
    }

    function test_constructorZeroAddress() public {
        vm.expectRevert(TaskEscrow.ZeroAddress.selector);
        new TaskEscrow(address(0), treasury, arbiter, 0);
        vm.expectRevert(TaskEscrow.ZeroAddress.selector);
        new TaskEscrow(address(usdc), address(0), arbiter, 0);
        vm.expectRevert(TaskEscrow.ZeroAddress.selector);
        new TaskEscrow(address(usdc), treasury, address(0), 0);
    }

    function test_initOnlyOwnerOnce() public {
        TaskEscrow e = new TaskEscrow(address(usdc), treasury, arbiter, 0);
        vm.prank(alice);
        vm.expectRevert(TaskEscrow.Unauthorized.selector);
        e.init();
        e.init();
        vm.expectRevert(TaskEscrow.Unauthorized.selector);
        e.init();
    }

    function test_postStoresAndEscrows() public {
        uint256 id = _post();
        assertEq(id, 1);
        assertEq(escrow.nextId(), 2);
        assertEq(usdc.balanceOf(address(escrow)), REWARD);
        (address r, uint256 reward, uint64 c, uint64 v, bytes32 h, TaskEscrow.Status s, address w, uint256 n) =
            escrow.tasks(id);
        assertEq(r, requester);
        assertEq(reward, REWARD);
        assertEq(c, commitDl);
        assertEq(v, reviewDl);
        assertEq(h, keccak256("spec"));
        assertEq(uint8(s), 0);
        assertEq(w, address(0));
        assertEq(n, 0);
    }

    function test_postZeroReward() public {
        vm.prank(requester);
        vm.expectRevert(TaskEscrow.ZeroReward.selector);
        escrow.post(0, commitDl, reviewDl, 0);
    }

    function test_postBadDeadlines() public {
        vm.startPrank(requester);
        vm.expectRevert(TaskEscrow.BadDeadlines.selector);
        escrow.post(REWARD, uint64(block.timestamp), reviewDl, 0);
        vm.expectRevert(TaskEscrow.BadDeadlines.selector);
        escrow.post(REWARD, commitDl, commitDl, 0);
        vm.expectRevert(TaskEscrow.BadDeadlines.selector);
        escrow.post(REWARD, reviewDl, commitDl, 0);
        vm.stopPrank();
    }

    function test_commitRecords() public {
        uint256 id = _post();
        _commit(id, alice);
        (bytes32 h, uint64 at) = escrow.commitOf(id, alice);
        assertEq(h, keccak256(abi.encodePacked(alice)));
        assertEq(at, block.timestamp);
        assertEq(escrow.committers(id).length, 1);
        assertEq(escrow.committers(id)[0], alice);
    }

    function test_commitAfterDeadline() public {
        uint256 id = _post();
        vm.warp(commitDl);
        vm.prank(alice);
        vm.expectRevert(TaskEscrow.CommitClosed.selector);
        escrow.commit(id, bytes32(uint256(1)));
    }

    function test_commitByRequester() public {
        uint256 id = _post();
        vm.prank(requester);
        vm.expectRevert(TaskEscrow.SelfCommit.selector);
        escrow.commit(id, bytes32(uint256(1)));
    }

    function test_commitDuplicate() public {
        uint256 id = _post();
        _commit(id, alice);
        vm.prank(alice);
        vm.expectRevert(TaskEscrow.AlreadyCommitted.selector);
        escrow.commit(id, bytes32(uint256(2)));
    }

    function test_commitZeroHash() public {
        uint256 id = _post();
        vm.prank(alice);
        vm.expectRevert(TaskEscrow.ZeroHash.selector);
        escrow.commit(id, bytes32(0));
    }

    function test_commitMax() public {
        uint256 id = _post();
        for (uint256 i; i < escrow.MAX_COMMITS(); i++) {
            _commit(id, address(uint160(0x1000 + i)));
        }
        vm.prank(alice);
        vm.expectRevert(TaskEscrow.TooManyCommits.selector);
        escrow.commit(id, bytes32(uint256(1)));
    }

    function test_commitNotOpen() public {
        uint256 id = _post();
        _commit(id, alice);
        vm.prank(requester);
        escrow.award(id, alice);
        vm.prank(bob);
        vm.expectRevert(TaskEscrow.NotOpen.selector);
        escrow.commit(id, bytes32(uint256(1)));
    }

    function test_awardPaysMinusFee() public {
        uint256 id = _post();
        _commit(id, alice);
        vm.expectEmit(address(escrow));
        emit TaskEscrow.Awarded(id, alice, 980e6, 20e6, false);
        vm.prank(requester);
        escrow.award(id, alice);
        assertEq(escrow.claimable(alice), 980e6);
        assertEq(escrow.claimable(treasury), 20e6);
        assertEq(uint8(_status(id)), 1);
        (,,,,,, address w,) = escrow.tasks(id);
        assertEq(w, alice);
    }

    function test_awardOnlyRequester() public {
        uint256 id = _post();
        _commit(id, alice);
        vm.prank(bob);
        vm.expectRevert(TaskEscrow.Unauthorized.selector);
        escrow.award(id, alice);
    }

    function test_awardNonCommitter() public {
        uint256 id = _post();
        _commit(id, alice);
        vm.prank(requester);
        vm.expectRevert(TaskEscrow.NotCommitter.selector);
        escrow.award(id, bob);
    }

    function test_awardAfterReviewDeadline() public {
        uint256 id = _post();
        _commit(id, alice);
        vm.warp(reviewDl);
        vm.prank(requester);
        vm.expectRevert(TaskEscrow.ReviewClosed.selector);
        escrow.award(id, alice);
    }

    function test_doubleAward() public {
        uint256 id = _post();
        _commit(id, alice);
        vm.startPrank(requester);
        escrow.award(id, alice);
        vm.expectRevert(TaskEscrow.NotOpen.selector);
        escrow.award(id, alice);
        vm.stopPrank();
    }

    function test_arbitrateOnlyArbiter() public {
        uint256 id = _post();
        _commit(id, alice);
        vm.warp(reviewDl);
        vm.prank(requester);
        vm.expectRevert(TaskEscrow.Unauthorized.selector);
        escrow.arbitrate(id, alice);
    }

    function test_arbitrateBeforeReviewDeadline() public {
        uint256 id = _post();
        _commit(id, alice);
        vm.warp(reviewDl - 1);
        vm.prank(arbiter);
        vm.expectRevert(TaskEscrow.ReviewOpen.selector);
        escrow.arbitrate(id, alice);
    }

    function test_arbitrateAwards() public {
        uint256 id = _post();
        _commit(id, alice);
        vm.warp(reviewDl);
        vm.expectEmit(address(escrow));
        emit TaskEscrow.Awarded(id, alice, 980e6, 20e6, true);
        vm.prank(arbiter);
        escrow.arbitrate(id, alice);
        assertEq(escrow.claimable(alice), 980e6);
        assertEq(escrow.claimable(treasury), 20e6);
        assertEq(uint8(_status(id)), 1);
    }

    function test_arbitrateZeroRefundsRequester() public {
        uint256 id = _post();
        _commit(id, alice);
        vm.warp(reviewDl);
        vm.prank(arbiter);
        escrow.arbitrate(id, address(0));
        assertEq(escrow.claimable(requester), REWARD);
        assertEq(escrow.claimable(alice), 0);
        assertEq(uint8(_status(id)), 2);
    }

    function test_arbitrateNonCommitter() public {
        uint256 id = _post();
        _commit(id, alice);
        vm.warp(reviewDl);
        vm.prank(arbiter);
        vm.expectRevert(TaskEscrow.NotCommitter.selector);
        escrow.arbitrate(id, bob);
    }

    function test_arbitrateNoCommits() public {
        uint256 id = _post();
        vm.warp(reviewDl);
        vm.prank(arbiter);
        vm.expectRevert(TaskEscrow.NoCommits.selector);
        escrow.arbitrate(id, address(0));
    }

    function test_arbitrateAfterAward() public {
        uint256 id = _post();
        _commit(id, alice);
        vm.prank(requester);
        escrow.award(id, alice);
        vm.warp(reviewDl);
        vm.prank(arbiter);
        vm.expectRevert(TaskEscrow.NotOpen.selector);
        escrow.arbitrate(id, address(0));
    }

    function test_commitReservedRoles() public {
        uint256 id = _post();
        address[3] memory roles = [arbiter, treasury, escrow.owner()];
        for (uint256 i; i < roles.length; i++) {
            vm.prank(roles[i]);
            vm.expectRevert(TaskEscrow.Reserved.selector);
            escrow.commit(id, bytes32(uint256(1)));
        }
    }

    function test_refundStaleBeforeGrace() public {
        uint256 id = _post();
        _commit(id, alice);
        vm.warp(reviewDl + escrow.ARBITER_GRACE() - 1);
        vm.expectRevert(TaskEscrow.ReviewOpen.selector);
        escrow.refundStale(id);
        vm.warp(reviewDl);
        vm.expectRevert(TaskEscrow.ReviewOpen.selector);
        escrow.refundStale(id);
    }

    function test_refundStaleAtGrace() public {
        uint256 id = _post();
        _commit(id, alice);
        vm.warp(reviewDl + escrow.ARBITER_GRACE());
        vm.expectEmit(address(escrow));
        emit TaskEscrow.Refunded(id, requester, REWARD);
        vm.prank(bob);
        escrow.refundStale(id);
        assertEq(escrow.claimable(requester), REWARD);
        assertEq(uint8(_status(id)), 2);
    }

    function test_refundStaleNoCommits() public {
        uint256 id = _post();
        vm.warp(reviewDl + escrow.ARBITER_GRACE());
        vm.expectRevert(TaskEscrow.NoCommits.selector);
        escrow.refundStale(id);
    }

    function test_refundStaleDoubleSettle() public {
        uint256 id = _post();
        _commit(id, alice);
        vm.warp(reviewDl + escrow.ARBITER_GRACE());
        escrow.refundStale(id);
        vm.expectRevert(TaskEscrow.NotOpen.selector);
        escrow.refundStale(id);
    }

    function test_refundStaleAfterAward() public {
        uint256 id = _post();
        _commit(id, alice);
        vm.prank(requester);
        escrow.award(id, alice);
        vm.warp(reviewDl + escrow.ARBITER_GRACE());
        vm.expectRevert(TaskEscrow.NotOpen.selector);
        escrow.refundStale(id);
    }

    function test_arbitrateInsideGrace() public {
        uint256 id = _post();
        _commit(id, alice);
        vm.warp(reviewDl + escrow.ARBITER_GRACE() - 1);
        vm.prank(arbiter);
        escrow.arbitrate(id, alice);
        assertEq(uint8(_status(id)), 1);
    }

    function test_arbitrateAfterRefundStale() public {
        uint256 id = _post();
        _commit(id, alice);
        vm.warp(reviewDl + escrow.ARBITER_GRACE());
        escrow.refundStale(id);
        vm.prank(arbiter);
        vm.expectRevert(TaskEscrow.NotOpen.selector);
        escrow.arbitrate(id, alice);
    }

    function test_refundNoCommits() public {
        uint256 id = _post();
        vm.warp(commitDl);
        vm.expectEmit(address(escrow));
        emit TaskEscrow.Refunded(id, requester, REWARD);
        vm.prank(alice);
        escrow.refund(id);
        assertEq(escrow.claimable(requester), REWARD);
        assertEq(uint8(_status(id)), 2);
    }

    function test_refundBeforeCommitDeadline() public {
        uint256 id = _post();
        vm.expectRevert(TaskEscrow.CommitClosed.selector);
        escrow.refund(id);
    }

    function test_refundWithCommitsReverts() public {
        uint256 id = _post();
        _commit(id, alice);
        vm.warp(reviewDl + 1000);
        vm.prank(requester);
        vm.expectRevert(TaskEscrow.HasCommits.selector);
        escrow.refund(id);
    }

    function test_doubleRefund() public {
        uint256 id = _post();
        vm.warp(commitDl);
        escrow.refund(id);
        vm.expectRevert(TaskEscrow.NotOpen.selector);
        escrow.refund(id);
    }

    function test_refundAfterAward() public {
        uint256 id = _post();
        _commit(id, alice);
        vm.prank(requester);
        escrow.award(id, alice);
        vm.warp(reviewDl);
        vm.expectRevert(TaskEscrow.NotOpen.selector);
        escrow.refund(id);
    }

    function test_requesterCannotRecoverAfterCommit() public {
        uint256 id = _post();
        _commit(id, alice);
        vm.warp(reviewDl);
        vm.startPrank(requester);
        vm.expectRevert(TaskEscrow.HasCommits.selector);
        escrow.refund(id);
        vm.expectRevert(TaskEscrow.Unauthorized.selector);
        escrow.arbitrate(id, address(0));
        vm.expectRevert(TaskEscrow.ReviewClosed.selector);
        escrow.award(id, alice);
        vm.expectRevert(TaskEscrow.NothingToWithdraw.selector);
        escrow.withdraw();
        vm.stopPrank();
    }

    function test_withdrawZeroesBalance() public {
        uint256 id = _post();
        _commit(id, alice);
        vm.prank(requester);
        escrow.award(id, alice);
        vm.expectEmit(address(escrow));
        emit TaskEscrow.Withdrawn(alice, 980e6);
        vm.prank(alice);
        escrow.withdraw();
        assertEq(usdc.balanceOf(alice), 980e6);
        assertEq(escrow.claimable(alice), 0);
        vm.prank(alice);
        vm.expectRevert(TaskEscrow.NothingToWithdraw.selector);
        escrow.withdraw();
        vm.prank(treasury);
        escrow.withdraw();
        assertEq(usdc.balanceOf(treasury), 20e6);
        assertEq(usdc.balanceOf(address(escrow)), 0);
    }

    function testFuzz_feeRounding(uint256 reward) public {
        reward = bound(reward, 1, 500_000e6);
        vm.prank(requester);
        uint256 id = escrow.post(reward, commitDl, reviewDl, 0);
        _commit(id, alice);
        vm.prank(requester);
        escrow.award(id, alice);
        uint256 fee = reward * escrow.FEE_BPS() / 10_000;
        assertEq(escrow.claimable(alice), reward - fee);
        assertEq(escrow.claimable(treasury), fee);
        assertEq(escrow.claimable(alice) + escrow.claimable(treasury), reward);
    }

    uint256 internal constant BOND = 5e6;

    function _bonded() internal returns (TaskEscrow e, uint256 id) {
        e = new TaskEscrow(address(usdc), treasury, arbiter, BOND);
        e.init();
        address[3] memory users = [requester, alice, bob];
        for (uint256 i; i < users.length; i++) {
            if (users[i] != requester) usdc.mint(users[i], BOND);
            vm.prank(users[i]);
            usdc.approve(address(e), type(uint256).max);
        }
        vm.prank(requester);
        id = e.post(REWARD, commitDl, reviewDl, keccak256("spec"));
        vm.prank(alice);
        e.commit(id, bytes32(uint256(1)));
        vm.prank(bob);
        e.commit(id, bytes32(uint256(2)));
    }

    function _assertBondsBack(TaskEscrow e) internal view {
        assertEq(e.bonded(), 0);
        assertEq(
            usdc.balanceOf(address(e)),
            e.claimable(alice) + e.claimable(bob) + e.claimable(requester) + e.claimable(treasury)
        );
    }

    function test_bondPulledOnCommit() public {
        (TaskEscrow e,) = _bonded();
        assertEq(e.BOND(), BOND);
        assertEq(usdc.balanceOf(alice), 0);
        assertEq(usdc.balanceOf(bob), 0);
        assertEq(e.bonded(), 2 * BOND);
        assertEq(usdc.balanceOf(address(e)), REWARD + 2 * BOND);
    }

    function test_bondCommitWithoutAllowance() public {
        TaskEscrow e = new TaskEscrow(address(usdc), treasury, arbiter, BOND);
        e.init();
        vm.startPrank(requester);
        usdc.approve(address(e), REWARD);
        uint256 id = e.post(REWARD, commitDl, reviewDl, 0);
        vm.stopPrank();
        usdc.mint(alice, BOND);
        vm.prank(alice);
        vm.expectRevert();
        e.commit(id, bytes32(uint256(1)));
        assertEq(e.bonded(), 0);
        assertEq(e.committers(id).length, 0);
    }

    function test_bondReturnedOnAward() public {
        (TaskEscrow e, uint256 id) = _bonded();
        vm.prank(requester);
        e.award(id, alice);
        assertEq(e.claimable(alice), 980e6 + BOND);
        assertEq(e.claimable(bob), BOND);
        assertEq(e.claimable(treasury), 20e6);
        _assertBondsBack(e);
    }

    function test_bondReturnedOnArbitrate() public {
        (TaskEscrow e, uint256 id) = _bonded();
        vm.warp(reviewDl);
        vm.prank(arbiter);
        e.arbitrate(id, bob);
        assertEq(e.claimable(alice), BOND);
        assertEq(e.claimable(bob), 980e6 + BOND);
        _assertBondsBack(e);
    }

    function test_bondReturnedOnArbitrateRefund() public {
        (TaskEscrow e, uint256 id) = _bonded();
        vm.warp(reviewDl);
        vm.prank(arbiter);
        e.arbitrate(id, address(0));
        assertEq(e.claimable(requester), REWARD);
        assertEq(e.claimable(alice), BOND);
        assertEq(e.claimable(bob), BOND);
        _assertBondsBack(e);
    }

    function test_bondReturnedOnRefundStale() public {
        (TaskEscrow e, uint256 id) = _bonded();
        vm.warp(reviewDl + e.ARBITER_GRACE());
        e.refundStale(id);
        assertEq(e.claimable(requester), REWARD);
        assertEq(e.claimable(alice), BOND);
        assertEq(e.claimable(bob), BOND);
        _assertBondsBack(e);
    }

    function test_bondWithdrawEmptiesEscrow() public {
        (TaskEscrow e, uint256 id) = _bonded();
        vm.prank(requester);
        e.award(id, alice);
        address[3] memory users = [alice, bob, treasury];
        for (uint256 i; i < users.length; i++) {
            vm.prank(users[i]);
            e.withdraw();
        }
        assertEq(usdc.balanceOf(bob), BOND);
        assertEq(usdc.balanceOf(alice), 980e6 + BOND);
        assertEq(usdc.balanceOf(address(e)), 0);
    }

    function test_bondZeroPullsNothing() public {
        uint256 id = _post();
        _commit(id, alice);
        assertEq(escrow.BOND(), 0);
        assertEq(escrow.bonded(), 0);
        assertEq(usdc.balanceOf(address(escrow)), REWARD);
        vm.prank(requester);
        escrow.award(id, alice);
        assertEq(escrow.claimable(alice), 980e6);
    }
}
