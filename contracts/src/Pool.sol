// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IHederaTokenService} from "hedera-forking/IHederaTokenService.sol";
import {HederaResponseCodes} from "hedera-forking/HederaResponseCodes.sol";
import {IERC20} from "hedera-forking/IERC20.sol";

contract Pool {
    IHederaTokenService private constant HTS = IHederaTokenService(address(0x167));
    uint256 public constant RESERVE_BPS = 1000;
    uint256 public constant PROTOCOL_FEE_BPS = 200;
    uint256 private constant SUPPLY_KEY = 16;
    int64 private constant AUTO_RENEW = 7776000;

    address public immutable usdc;
    address public immutable owner;
    address public immutable treasury;
    address public rfLP;
    address public sweep;
    uint256 public outstanding;
    uint256 public reserve;
    uint256 public shares;

    event Deposited(address lender, uint256 assets, uint256 shares);
    event Withdrawn(address lender, uint256 shares, uint256 assets);
    event Funded(address host, uint256 amount);
    event Collected(uint256 amount, uint256 principal, uint256 reserveCut, uint256 fee);
    event WrittenOff(uint256 principal, uint256 covered);

    error Unauthorized();
    error HtsFailed(int64 code);
    error Insufficient();
    error TransferFailed();
    error ZeroShares();
    error TooLarge();
    error ZeroTreasury();

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    modifier onlySweep() {
        if (msg.sender != sweep) revert Unauthorized();
        _;
    }

    constructor(address usdc_, address treasury_) {
        if (treasury_ == address(0)) revert ZeroTreasury();
        usdc = usdc_;
        owner = msg.sender;
        treasury = treasury_;
    }

    function init() external payable onlyOwner {
        if (rfLP != address(0)) revert Unauthorized();
        _check(HTS.associateToken(address(this), usdc));
        IHederaTokenService.TokenKey[] memory keys = new IHederaTokenService.TokenKey[](1);
        keys[0] = IHederaTokenService.TokenKey(SUPPLY_KEY, IHederaTokenService.KeyValue(false, address(this), "", "", address(0)));
        IHederaTokenService.HederaToken memory token;
        token.name = "Rentflow LP";
        token.symbol = "rfLP";
        token.treasury = address(this);
        token.tokenKeys = keys;
        token.expiry = IHederaTokenService.Expiry(0, address(this), AUTO_RENEW);
        (int64 code, address created) = HTS.createFungibleToken{value: msg.value}(token, 0, 6);
        _check(code);
        rfLP = created;
    }

    function setSweep(address sweep_) external onlyOwner {
        if (sweep != address(0)) revert Unauthorized();
        sweep = sweep_;
    }

    function totalAssets() public view returns (uint256) {
        return IERC20(usdc).balanceOf(address(this)) - reserve + outstanding;
    }

    function available() public view returns (uint256) {
        return IERC20(usdc).balanceOf(address(this)) - reserve;
    }

    function pricePerShare() external view returns (uint256) {
        return (totalAssets() + 1) * 1e6 / (shares + 1);
    }

    function deposit(uint256 assets) external {
        uint256 minted = assets * (shares + 1) / (totalAssets() + 1);
        if (minted == 0) revert ZeroShares();
        _pull(usdc, msg.sender, assets);
        (int64 code,,) = HTS.mintToken(rfLP, _i64(minted), new bytes[](0));
        _check(code);
        shares += minted;
        _send(rfLP, msg.sender, minted);
        emit Deposited(msg.sender, assets, minted);
    }

    function withdraw(uint256 shareAmt) external {
        uint256 assets = shareAmt * (totalAssets() + 1) / (shares + 1);
        if (assets > available()) revert Insufficient();
        _pull(rfLP, msg.sender, shareAmt);
        (int64 code,) = HTS.burnToken(rfLP, _i64(shareAmt), new int64[](0));
        _check(code);
        shares -= shareAmt;
        _send(usdc, msg.sender, assets);
        emit Withdrawn(msg.sender, shareAmt, assets);
    }

    function fund(address host, uint256 amount) external onlySweep {
        if (amount > available()) revert Insufficient();
        outstanding += amount;
        _send(usdc, host, amount);
        emit Funded(host, amount);
    }

    function collect(uint256 amount, uint256 principal) external onlySweep {
        uint256 yield_ = amount > principal ? amount - principal : 0;
        uint256 cut = yield_ * RESERVE_BPS / 1e4;
        uint256 fee = yield_ * PROTOCOL_FEE_BPS / 1e4;
        outstanding -= principal;
        reserve += cut;
        if (fee > 0) _send(usdc, treasury, fee);
        emit Collected(amount, principal, cut, fee);
    }

    function writeOff(uint256 principal) external onlySweep {
        uint256 covered = principal < reserve ? principal : reserve;
        reserve -= covered;
        outstanding -= principal;
        emit WrittenOff(principal, covered);
    }

    function _i64(uint256 x) private pure returns (int64) {
        if (x > uint64(type(int64).max)) revert TooLarge();
        return int64(uint64(x));
    }

    function _check(int64 code) private pure {
        if (code != HederaResponseCodes.SUCCESS) revert HtsFailed(code);
    }

    function _pull(address token, address from, uint256 amount) private {
        if (!IERC20(token).transferFrom(from, address(this), amount)) revert TransferFailed();
    }

    function _send(address token, address to, uint256 amount) private {
        if (!IERC20(token).transfer(to, amount)) revert TransferFailed();
    }
}
