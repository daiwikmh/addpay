// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IHederaTokenService} from "hedera-forking/IHederaTokenService.sol";
import {HederaResponseCodes} from "hedera-forking/HederaResponseCodes.sol";
import {IERC20} from "hedera-forking/IERC20.sol";

contract TaskEscrow {
    IHederaTokenService private constant HTS = IHederaTokenService(address(0x167));
    uint256 public constant FEE_BPS = 200;
    uint256 public constant MAX_COMMITS = 16;
    uint256 public constant ARBITER_GRACE = 1 days;

    enum Status {
        Open,
        Paid,
        Refunded
    }

    struct Task {
        address requester;
        uint256 reward;
        uint64 commitDeadline;
        uint64 reviewDeadline;
        bytes32 specHash;
        Status status;
        address winner;
        uint256 commitCount;
    }

    struct Commit {
        bytes32 hash;
        uint64 at;
    }

    address public immutable usdc;
    address public immutable owner;
    address public immutable treasury;
    address public immutable arbiter;
    uint256 public immutable BOND;
    bool public initialized;
    uint256 public nextId = 1;
    uint256 public bonded;
    mapping(uint256 => Task) public tasks;
    mapping(uint256 => mapping(address => Commit)) public commitOf;
    mapping(address => uint256) public claimable;
    mapping(uint256 => address[]) private _committers;

    event Posted(
        uint256 id, address requester, uint256 reward, uint64 commitDeadline, uint64 reviewDeadline, bytes32 specHash
    );
    event Committed(uint256 id, address agent, bytes32 resultHash);
    event Awarded(uint256 id, address agent, uint256 payout, uint256 fee, bool byArbiter);
    event Refunded(uint256 id, address requester, uint256 amount);
    event Withdrawn(address account, uint256 amount);

    error Unauthorized();
    error HtsFailed(int64 code);
    error TransferFailed();
    error ZeroAddress();
    error ZeroReward();
    error BadDeadlines();
    error NotOpen();
    error CommitClosed();
    error ReviewClosed();
    error ReviewOpen();
    error SelfCommit();
    error Reserved();
    error AlreadyCommitted();
    error TooManyCommits();
    error ZeroHash();
    error NotCommitter();
    error HasCommits();
    error NoCommits();
    error NothingToWithdraw();

    constructor(address usdc_, address treasury_, address arbiter_, uint256 bond_) {
        if (usdc_ == address(0) || treasury_ == address(0) || arbiter_ == address(0)) revert ZeroAddress();
        usdc = usdc_;
        owner = msg.sender;
        treasury = treasury_;
        arbiter = arbiter_;
        BOND = bond_;
    }

    function init() external payable {
        if (msg.sender != owner || initialized) revert Unauthorized();
        initialized = true;
        int64 code = HTS.associateToken(address(this), usdc);
        if (code != HederaResponseCodes.SUCCESS) revert HtsFailed(code);
    }

    function post(uint256 reward, uint64 commitDeadline, uint64 reviewDeadline, bytes32 specHash)
        external
        returns (uint256 id)
    {
        if (reward == 0) revert ZeroReward();
        if (block.timestamp >= commitDeadline || commitDeadline >= reviewDeadline) revert BadDeadlines();
        id = nextId++;
        tasks[id] = Task(msg.sender, reward, commitDeadline, reviewDeadline, specHash, Status.Open, address(0), 0);
        if (!IERC20(usdc).transferFrom(msg.sender, address(this), reward)) revert TransferFailed();
        emit Posted(id, msg.sender, reward, commitDeadline, reviewDeadline, specHash);
    }

    function commit(uint256 id, bytes32 resultHash) external {
        Task storage t = tasks[id];
        if (t.status != Status.Open) revert NotOpen();
        if (block.timestamp >= t.commitDeadline) revert CommitClosed();
        if (msg.sender == t.requester) revert SelfCommit();
        if (msg.sender == arbiter || msg.sender == treasury || msg.sender == owner) revert Reserved();
        if (commitOf[id][msg.sender].at != 0) revert AlreadyCommitted();
        if (t.commitCount >= MAX_COMMITS) revert TooManyCommits();
        if (resultHash == bytes32(0)) revert ZeroHash();
        commitOf[id][msg.sender] = Commit(resultHash, uint64(block.timestamp));
        _committers[id].push(msg.sender);
        t.commitCount++;
        if (BOND > 0) {
            bonded += BOND;
            if (!IERC20(usdc).transferFrom(msg.sender, address(this), BOND)) revert TransferFailed();
        }
        emit Committed(id, msg.sender, resultHash);
    }

    function award(uint256 id, address agent) external {
        Task storage t = tasks[id];
        if (msg.sender != t.requester) revert Unauthorized();
        if (t.status != Status.Open) revert NotOpen();
        if (block.timestamp >= t.reviewDeadline) revert ReviewClosed();
        if (commitOf[id][agent].at == 0) revert NotCommitter();
        _pay(id, t, agent, false);
    }

    function arbitrate(uint256 id, address agent) external {
        if (msg.sender != arbiter) revert Unauthorized();
        Task storage t = tasks[id];
        if (t.status != Status.Open) revert NotOpen();
        if (block.timestamp < t.reviewDeadline) revert ReviewOpen();
        if (t.commitCount == 0) revert NoCommits();
        if (agent == address(0)) {
            _refund(id, t);
            return;
        }
        if (commitOf[id][agent].at == 0) revert NotCommitter();
        _pay(id, t, agent, true);
    }

    function refund(uint256 id) external {
        Task storage t = tasks[id];
        if (t.status != Status.Open) revert NotOpen();
        if (block.timestamp < t.commitDeadline) revert CommitClosed();
        if (t.commitCount != 0) revert HasCommits();
        _refund(id, t);
    }

    function refundStale(uint256 id) external {
        Task storage t = tasks[id];
        if (t.status != Status.Open) revert NotOpen();
        if (t.commitCount == 0) revert NoCommits();
        if (block.timestamp < t.reviewDeadline + ARBITER_GRACE) revert ReviewOpen();
        _refund(id, t);
    }

    function withdraw() external {
        uint256 amount = claimable[msg.sender];
        if (amount == 0) revert NothingToWithdraw();
        claimable[msg.sender] = 0;
        if (!IERC20(usdc).transfer(msg.sender, amount)) revert TransferFailed();
        emit Withdrawn(msg.sender, amount);
    }

    function committers(uint256 id) external view returns (address[] memory) {
        return _committers[id];
    }

    function _pay(uint256 id, Task storage t, address agent, bool byArbiter) private {
        uint256 fee = t.reward * FEE_BPS / 10_000;
        uint256 payout = t.reward - fee;
        t.status = Status.Paid;
        t.winner = agent;
        claimable[agent] += payout;
        claimable[treasury] += fee;
        _releaseBonds(id);
        emit Awarded(id, agent, payout, fee, byArbiter);
    }

    function _refund(uint256 id, Task storage t) private {
        t.status = Status.Refunded;
        claimable[t.requester] += t.reward;
        _releaseBonds(id);
        emit Refunded(id, t.requester, t.reward);
    }

    function _releaseBonds(uint256 id) private {
        if (BOND == 0) return;
        address[] storage agents = _committers[id];
        for (uint256 i; i < agents.length; i++) {
            claimable[agents[i]] += BOND;
        }
        bonded -= BOND * agents.length;
    }
}
