// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "hedera-forking/IERC20.sol";

interface IPool {
    function fund(address host, uint256 amount) external;
    function collect(uint256 amount, uint256 principal) external;
    function writeOff(uint256 principal) external;
}

contract Sweep {
    uint16 public constant MIN_HOLDBACK_BPS = 2000;
    uint16 public constant MAX_HOLDBACK_BPS = 7000;
    uint256 public constant MIN_CAP_BPS = 10000;
    uint256 public constant MAX_CAP_BPS = 12500;
    uint256 public constant MAX_ADVANCE_PER_GPU = 5_000e6;

    uint8 public constant OFFERED = 0;
    uint8 public constant ACTIVE = 1;
    uint8 public constant CLOSED = 2;
    uint8 public constant DEFAULTED = 3;

    struct Loan {
        address host;
        uint32 gpus;
        uint16 holdbackBps;
        uint16 maxHoldbackBps;
        uint8 status;
        uint256 advance;
        uint256 cap;
        uint256 repaid;
        uint256 principalRepaid;
    }

    address public immutable pool;
    address public immutable usdc;
    address public immutable agent;
    mapping(uint256 => Loan) public loans;
    uint256 public loanCount;

    event Offered(uint256 id, address host, uint256 advance, uint256 cap, uint16 holdbackBps, uint16 maxHoldbackBps);
    event Accepted(uint256 id);
    event Paid(uint256 id, uint256 gross, uint256 toPool, uint256 toHost, uint256 repaid);
    event HoldbackSet(uint256 id, uint16 fromBps, uint16 toBps);
    event Closed(uint256 id);
    event Defaulted(uint256 id, uint256 principalLeft);

    error Unauthorized();
    error OutOfBounds();
    error BadStatus();
    error TransferFailed();

    modifier onlyAgent() {
        if (msg.sender != agent) revert Unauthorized();
        _;
    }

    constructor(address pool_, address usdc_, address agent_) {
        pool = pool_;
        usdc = usdc_;
        agent = agent_;
    }

    function offer(address host, uint32 gpus, uint256 advance, uint256 capBps, uint16 holdbackBps, uint16 maxHoldbackBps)
        external
        onlyAgent
        returns (uint256 id)
    {
        if (
            capBps < MIN_CAP_BPS || capBps > MAX_CAP_BPS || holdbackBps < MIN_HOLDBACK_BPS || holdbackBps > maxHoldbackBps
                || maxHoldbackBps > MAX_HOLDBACK_BPS || advance == 0 || advance > uint256(gpus) * MAX_ADVANCE_PER_GPU
        ) revert OutOfBounds();
        id = loanCount++;
        uint256 cap = advance * capBps / 1e4;
        loans[id] = Loan(host, gpus, holdbackBps, maxHoldbackBps, OFFERED, advance, cap, 0, 0);
        emit Offered(id, host, advance, cap, holdbackBps, maxHoldbackBps);
    }

    function accept(uint256 id) external {
        Loan storage loan = loans[id];
        if (msg.sender != loan.host) revert Unauthorized();
        if (loan.status != OFFERED) revert BadStatus();
        loan.status = ACTIVE;
        IPool(pool).fund(loan.host, loan.advance);
        emit Accepted(id);
    }

    function payout(uint256 id, uint256 amount) external {
        Loan storage loan = loans[id];
        if (loan.status == CLOSED) {
            _pull(msg.sender, loan.host, amount);
            emit Paid(id, amount, 0, amount, loan.repaid);
            return;
        }
        if (loan.status != ACTIVE) revert BadStatus();
        uint256 hold = amount * loan.holdbackBps / 1e4;
        uint256 left = loan.cap - loan.repaid;
        if (hold > left) hold = left;
        uint256 principal = hold == left ? loan.advance - loan.principalRepaid : hold * loan.advance / loan.cap;
        loan.repaid += hold;
        loan.principalRepaid += principal;
        _pull(msg.sender, pool, hold);
        _pull(msg.sender, loan.host, amount - hold);
        IPool(pool).collect(hold, principal);
        emit Paid(id, amount, hold, amount - hold, loan.repaid);
        if (loan.repaid == loan.cap) {
            loan.status = CLOSED;
            emit Closed(id);
        }
    }

    function setHoldback(uint256 id, uint16 bps) external onlyAgent {
        Loan storage loan = loans[id];
        if (loan.status != ACTIVE) revert BadStatus();
        if (bps < MIN_HOLDBACK_BPS || bps > loan.maxHoldbackBps) revert OutOfBounds();
        emit HoldbackSet(id, loan.holdbackBps, bps);
        loan.holdbackBps = bps;
    }

    function markDefault(uint256 id) external onlyAgent {
        Loan storage loan = loans[id];
        if (loan.status != ACTIVE) revert BadStatus();
        loan.status = DEFAULTED;
        uint256 left = loan.advance - loan.principalRepaid;
        IPool(pool).writeOff(left);
        emit Defaulted(id, left);
    }

    function getLoan(uint256 id) external view returns (Loan memory) {
        return loans[id];
    }

    function _pull(address from, address to, uint256 amount) private {
        if (amount > 0 && !IERC20(usdc).transferFrom(from, to, amount)) revert TransferFailed();
    }
}
