// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Minimal view of the MetaMask caveat enforcers the hub uses as
///         proof that a leash is real. Both are already deployed on Celo.
interface INativeTokenTransferAmountEnforcer {
    function spentMap(address delegationManager, bytes32 delegationHash)
        external
        view
        returns (uint256);
}

interface ILimitedCallsEnforcer {
    function callCounts(address delegationManager, bytes32 delegationHash)
        external
        view
        returns (uint256);
}

/// @title WristKeyAgentHub
/// @notice Discovery and audit registry for WristKey scoped-delegation agent
///         payments on Celo (chain 42220).
/// @dev This contract NEVER holds funds and NEVER holds keys. Value moves
///      directly delegator smart account -> recipient through the ERC-7710
///      DelegationManager (MetaMask Delegation Toolkit, deployed on Celo).
///      The hub only records delegation grants and payment receipts so other
///      builders and agents can discover delegation-enabled accounts and
///      verify an agent's activity on-chain.
///
///      Why registration is proof-based, not signature-based: an ERC-7710
///      leash only ever permits native-token transfers, so the delegator
///      account can never call this contract inside a redemption, and the
///      DeleGator account's ERC-1271 isValidSignature does not validate a
///      delegation's EIP-712 digest (verified on a Celo fork, 2026-11-27).
///      Instead the hub verifies the leash the way that cannot be faked:
///      it reads the DelegationManager's caveat enforcers. A record can
///      only be created after the leash has actually been redeemed at
///      least once (spent amount > 0 in the NativeTokenTransferAmount
///      enforcer). The leash terms recorded (cap, expiry, max calls) are
///      as-claimed by the registrant and mirror the signed leash off-chain
///      (published as delegation.json); the DelegationManager remains the
///      enforcer of the real terms.
///
///      Receipts are agent attestations: the recorded agent calls
///      recordPayment after each redemption, inside the leash's cap / call
///      budget / expiry (mirrored here as an audit layer). Settlement
///      proof is the native-token transfer itself, visible on CeloScan.
///
///      Positioning: Ethereum/Base remains the WGS foundation. This is the
///      Celo leg of the same scoped-delegation design (caps, allowlists,
///      expiry, revocation; signing on-device; WGS never takes custody),
///      built as agent-economy infrastructure for the Prezenti Frontier pool.
contract WristKeyAgentHub {
    address public immutable delegationManager;
    address public immutable nativeTransferEnforcer;
    address public immutable limitedCallsEnforcer;

    struct DelegationRecord {
        address delegatorAccount; // DeleGator smart account (ERC-4337)
        address agent; // agent key authorized by the ERC-7710 leash
        address token; // payment token (address(0) = native CELO)
        uint256 cap; // max total spend under the leash (token base units)
        uint256 spent; // spend attested through this hub
        uint256 expiry; // unix seconds; 0 = no expiry recorded
        uint256 maxCalls; // max redemptions under the leash
        uint256 callsUsed; // redemptions attested through this hub
        uint256 agentId; // ERC-8004 agent id (0 until registered)
        bytes32 delegationHash; // EIP-712 hash of the signed leash
        bool revoked;
    }

    /// @notice delegatorAccount => agent => record
    mapping(address => mapping(address => DelegationRecord)) private _records;

    event DelegationRegistered(
        address indexed delegatorAccount,
        address indexed agent,
        address indexed token,
        uint256 cap,
        uint256 expiry,
        uint256 maxCalls,
        uint256 agentId,
        bytes32 delegationHash
    );
    event PaymentRecorded(
        address indexed delegatorAccount,
        address indexed agent,
        address indexed token,
        uint256 amount,
        address recipient,
        uint256 spent,
        uint256 callsUsed
    );
    event DelegationRevoked(address indexed delegatorAccount, address indexed agent);
    event AgentIdLinked(
        address indexed delegatorAccount,
        address indexed agent,
        uint256 agentId
    );

    error DelegationNotRedeemed();
    error OnlyRecordedAgent();
    error NotDelegatorOrAgent();
    error NoSuchDelegation();
    error AlreadyRevoked();
    error DelegationExpired();
    error CapExceeded();
    error CallBudgetExceeded();
    error TokenMismatch();
    error AlreadyRegistered();

    constructor(
        address delegationManager_,
        address nativeTransferEnforcer_,
        address limitedCallsEnforcer_
    ) {
        delegationManager = delegationManager_;
        nativeTransferEnforcer = nativeTransferEnforcer_;
        limitedCallsEnforcer = limitedCallsEnforcer_;
    }

    /// @notice Register a delegation grant. Callable by anyone, but only
    ///         after the leash has been redeemed at least once: the hub
    ///         reads the DelegationManager's enforcers and requires
    ///         recorded spend (or a recorded call) for this delegation
    ///         hash. A record therefore only exists for a real, exercised
    ///         leash. Terms are as-claimed by the registrant (they mirror
    ///         the signed leash published off-chain).
    function registerDelegation(
        address delegatorAccount,
        address agent,
        address token,
        uint256 cap,
        uint256 expiry,
        uint256 maxCalls,
        uint256 agentId,
        bytes32 delegationHash
    ) external {
        if (_records[delegatorAccount][agent].delegatorAccount != address(0)) {
            revert AlreadyRegistered();
        }
        uint256 spent = INativeTokenTransferAmountEnforcer(nativeTransferEnforcer)
            .spentMap(delegationManager, delegationHash);
        uint256 calls = ILimitedCallsEnforcer(limitedCallsEnforcer)
            .callCounts(delegationManager, delegationHash);
        if (spent == 0 && calls == 0) revert DelegationNotRedeemed();
        _records[delegatorAccount][agent] = DelegationRecord({
            delegatorAccount: delegatorAccount,
            agent: agent,
            token: token,
            cap: cap,
            spent: 0,
            expiry: expiry,
            maxCalls: maxCalls,
            callsUsed: 0,
            agentId: agentId,
            delegationHash: delegationHash,
            revoked: false
        });
        emit DelegationRegistered(
            delegatorAccount,
            agent,
            token,
            cap,
            expiry,
            maxCalls,
            agentId,
            delegationHash
        );
    }

    /// @notice Attest a scoped payment. Called by the recorded agent after
    ///         a redemption (a separate transaction from the payment itself,
    ///         which the leash's native-transfer scope does not allow to
    ///         carry contract calls). Mirrors the leash terms as an audit
    ///         layer; the DelegationManager remains the enforcer.
    function recordPayment(
        address delegatorAccount,
        address token,
        uint256 amount,
        address recipient
    ) external {
        DelegationRecord storage record = _records[delegatorAccount][msg.sender];
        if (record.delegatorAccount == address(0)) revert NoSuchDelegation();
        if (record.revoked) revert AlreadyRevoked();
        if (record.expiry != 0 && block.timestamp > record.expiry) {
            revert DelegationExpired();
        }
        if (record.token != token) revert TokenMismatch();
        if (record.spent + amount > record.cap) revert CapExceeded();
        if (record.callsUsed + 1 > record.maxCalls) revert CallBudgetExceeded();

        record.spent += amount;
        record.callsUsed += 1;
        emit PaymentRecorded(
            delegatorAccount,
            msg.sender,
            token,
            amount,
            recipient,
            record.spent,
            record.callsUsed
        );
    }

    /// @notice Revoke a delegation record. The delegator account or the
    ///         recorded agent. (On-chain enforcement is revocation of the
    ///         leash itself via the DelegationManager; this marks the
    ///         registry record revoked.)
    function revokeDelegation(address delegatorAccount, address agent) external {
        if (msg.sender != delegatorAccount && msg.sender != agent) {
            revert NotDelegatorOrAgent();
        }
        DelegationRecord storage record = _records[delegatorAccount][agent];
        if (record.delegatorAccount == address(0)) revert NoSuchDelegation();
        record.revoked = true;
        emit DelegationRevoked(delegatorAccount, agent);
    }

    /// @notice Link (or update) the ERC-8004 agent id for a delegation.
    ///         Called by the recorded agent for its own record.
    function linkAgentId(address delegatorAccount, uint256 agentId) external {
        DelegationRecord storage record = _records[delegatorAccount][msg.sender];
        if (record.delegatorAccount == address(0)) revert NoSuchDelegation();
        record.agentId = agentId;
        emit AgentIdLinked(delegatorAccount, msg.sender, agentId);
    }

    function getDelegation(
        address delegatorAccount,
        address agent
    ) external view returns (DelegationRecord memory) {
        return _records[delegatorAccount][agent];
    }

    function isActive(
        address delegatorAccount,
        address agent
    ) external view returns (bool) {
        DelegationRecord storage record = _records[delegatorAccount][agent];
        if (record.delegatorAccount == address(0)) return false;
        if (record.revoked) return false;
        if (record.expiry != 0 && block.timestamp > record.expiry) return false;
        if (record.spent >= record.cap) return false;
        if (record.callsUsed >= record.maxCalls) return false;
        return true;
    }
}
