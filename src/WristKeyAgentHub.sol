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

interface IERC8004IdentityRegistry {
    function ownerOf(uint256 agentId) external view returns (address);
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
    // Mutable (owner-rotatable) so a compromised/migrated enforcer or
    // DelegationManager does not brick the registry (FYEO info finding).
    address public delegationManager;
    address public nativeTransferEnforcer;
    address public limitedCallsEnforcer;
    address public immutable erc8004Registry; // address(0) disables agentId linking
    address public owner;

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
        address delegatorOwner; // optional EOA set BY the delegator account
        bool revoked;
    }

    /// @notice delegatorAccount => agent => record
    mapping(address => mapping(address => DelegationRecord)) private _records;
    /// @notice delegationHash => pair key; one record per redeemed leash,
    ///         so a single redemption cannot spam/squat unlimited records.
    mapping(bytes32 => bytes32) private _hashPair;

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
    event DelegationUnrevoked(address indexed delegatorAccount, address indexed agent);
    event DelegatorOwnerSet(address indexed delegatorAccount, address indexed agent, address delegatorOwner);
    event AgentRotated(address indexed delegatorAccount, address indexed oldAgent, address indexed newAgent);
    event ProofAddressesUpdated(address delegationManager, address nativeTransferEnforcer, address limitedCallsEnforcer);
    event OwnershipTransferred(address indexed oldOwner, address indexed newOwner);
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
    error ZeroAddress();
    error InvalidTerms();
    error HashAlreadyUsed();
    error AgentIdNotOwned();
    error NotOwner();
    error NotDelegator();
    error ProofBelowAttestation();

    constructor(
        address delegationManager_,
        address nativeTransferEnforcer_,
        address limitedCallsEnforcer_,
        address erc8004Registry_
    ) {
        if (delegationManager_ == address(0) || nativeTransferEnforcer_ == address(0)
            || limitedCallsEnforcer_ == address(0)) revert ZeroAddress();
        delegationManager = delegationManager_;
        nativeTransferEnforcer = nativeTransferEnforcer_;
        limitedCallsEnforcer = limitedCallsEnforcer_;
        erc8004Registry = erc8004Registry_;
        owner = msg.sender;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        emit OwnershipTransferred(owner, newOwner);
        owner = newOwner;
    }

    /// @notice Rotate proof addresses if enforcers/manager migrate.
    function setProofAddresses(
        address delegationManager_,
        address nativeTransferEnforcer_,
        address limitedCallsEnforcer_
    ) external onlyOwner {
        if (delegationManager_ == address(0) || nativeTransferEnforcer_ == address(0)
            || limitedCallsEnforcer_ == address(0)) revert ZeroAddress();
        delegationManager = delegationManager_;
        nativeTransferEnforcer = nativeTransferEnforcer_;
        limitedCallsEnforcer = limitedCallsEnforcer_;
        emit ProofAddressesUpdated(delegationManager_, nativeTransferEnforcer_, limitedCallsEnforcer_);
    }

    function _verifyAgentId(address agent, uint256 agentId) internal view {
        if (agentId == 0) return;
        if (erc8004Registry == address(0)) revert AgentIdNotOwned();
        if (IERC8004IdentityRegistry(erc8004Registry).ownerOf(agentId) != agent) {
            revert AgentIdNotOwned();
        }
    }

    function _isExpired(DelegationRecord storage r) internal view returns (bool) {
        return r.expiry != 0 && block.timestamp >= r.expiry;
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
        // Only the agent itself may register its record: no third-party
        // squatting of (delegator, agent) slots.
        if (msg.sender != agent) revert OnlyRecordedAgent();
        if (delegatorAccount == address(0) || agent == address(0)) revert ZeroAddress();
        if (cap == 0 || maxCalls == 0 || delegationHash == bytes32(0)) revert InvalidTerms();
        if (expiry != 0 && expiry <= block.timestamp) revert InvalidTerms();
        DelegationRecord storage existing = _records[delegatorAccount][agent];
        bool replacing = existing.delegatorAccount != address(0);
        if (replacing && !existing.revoked && !_isExpired(existing)) {
            revert AlreadyRegistered();
        }
        // One record per redeemed leash hash, ever, for a given pair.
        bytes32 pairKey = keccak256(abi.encode(delegatorAccount, agent));
        bytes32 usedBy = _hashPair[delegationHash];
        if (usedBy != bytes32(0) && usedBy != pairKey) revert HashAlreadyUsed();
        uint256 spent = INativeTokenTransferAmountEnforcer(nativeTransferEnforcer)
            .spentMap(delegationManager, delegationHash);
        uint256 calls = ILimitedCallsEnforcer(limitedCallsEnforcer)
            .callCounts(delegationManager, delegationHash);
        if (spent == 0 && calls == 0) revert DelegationNotRedeemed();
        // Claimed terms must not contradict enforcer proof.
        if (token == address(0) && spent > cap) revert InvalidTerms();
        if (calls > maxCalls) revert InvalidTerms();
        _verifyAgentId(agent, agentId);
        DelegationRecord storage r = _records[delegatorAccount][agent];
        address keepOwner = replacing ? r.delegatorOwner : address(0);
        r.delegatorAccount = delegatorAccount;
        r.agent = agent;
        r.token = token;
        r.cap = cap;
        r.spent = 0;
        r.expiry = expiry;
        r.maxCalls = maxCalls;
        r.callsUsed = 0;
        r.agentId = agentId;
        r.delegationHash = delegationHash;
        r.delegatorOwner = keepOwner;
        r.revoked = false;
        _hashPair[delegationHash] = pairKey;
        emit DelegationRegistered(
            delegatorAccount, agent, token, cap, expiry, maxCalls, agentId, delegationHash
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
        if (_isExpired(record)) revert DelegationExpired();
        if (record.token != token) revert TokenMismatch();
        if (record.spent + amount > record.cap) revert CapExceeded();
        if (record.callsUsed + 1 > record.maxCalls) revert CallBudgetExceeded();

        // Cross-check attestation against enforcer proof: the hub never
        // attests more spend/calls than the DelegationManager recorded.
        uint256 proofCalls = ILimitedCallsEnforcer(limitedCallsEnforcer)
            .callCounts(delegationManager, record.delegationHash);
        if (proofCalls < record.callsUsed + 1) revert ProofBelowAttestation();
        if (token == address(0)) {
            uint256 proofSpent = INativeTokenTransferAmountEnforcer(nativeTransferEnforcer)
                .spentMap(delegationManager, record.delegationHash);
            if (proofSpent < record.spent + amount) revert ProofBelowAttestation();
        }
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

    /// @notice Revoke a delegation record. Delegator account, its owner
    ///         EOA (set by the delegator itself), or the recorded agent.
    ///         Revocation is NOT terminal: the delegator/owner can unrevoke,
    ///         and a revoked/expired record can be re-registered.
    function revokeDelegation(address delegatorAccount, address agent) external {
        DelegationRecord storage record = _records[delegatorAccount][agent];
        if (record.delegatorAccount == address(0)) revert NoSuchDelegation();
        if (msg.sender != delegatorAccount && msg.sender != agent
            && msg.sender != record.delegatorOwner) {
            revert NotDelegatorOrAgent();
        }
        if (record.revoked) revert AlreadyRevoked();
        record.revoked = true;
        emit DelegationRevoked(delegatorAccount, agent);
    }

    /// @notice Undo an agent-initiated revocation. Delegator/owner only.
    function unrevokeDelegation(address delegatorAccount, address agent) external {
        DelegationRecord storage record = _records[delegatorAccount][agent];
        if (record.delegatorAccount == address(0)) revert NoSuchDelegation();
        if (msg.sender != delegatorAccount && msg.sender != record.delegatorOwner) {
            revert NotDelegator();
        }
        record.revoked = false;
        emit DelegationUnrevoked(delegatorAccount, agent);
    }

    /// @notice Delegator account names its owner EOA, which can then
    ///         revoke/unrevoke/rotate without a smart-account call.
    function setDelegatorOwner(address agent, address delegatorOwner) external {
        DelegationRecord storage record = _records[msg.sender][agent];
        if (record.delegatorAccount == address(0)) revert NoSuchDelegation();
        record.delegatorOwner = delegatorOwner;
        emit DelegatorOwnerSet(msg.sender, agent, delegatorOwner);
    }

    /// @notice Rotate to a fresh agent key (e.g. leaked key). Delegator/
    ///         owner only; record, terms and hash move to the new agent.
    function rotateAgent(address delegatorAccount, address oldAgent, address newAgent) external {
        if (newAgent == address(0)) revert ZeroAddress();
        DelegationRecord storage record = _records[delegatorAccount][oldAgent];
        if (record.delegatorAccount == address(0)) revert NoSuchDelegation();
        if (msg.sender != delegatorAccount && msg.sender != record.delegatorOwner) {
            revert NotDelegator();
        }
        if (_records[delegatorAccount][newAgent].delegatorAccount != address(0)) {
            revert AlreadyRegistered();
        }
        DelegationRecord memory moved = record;
        moved.agent = newAgent;
        moved.agentId = 0; // identity must be re-verified for the new key
        delete _records[delegatorAccount][oldAgent];
        _records[delegatorAccount][newAgent] = moved;
        _hashPair[moved.delegationHash] =
            keccak256(abi.encode(delegatorAccount, newAgent));
        emit AgentRotated(delegatorAccount, oldAgent, newAgent);
    }

    /// @notice Link the ERC-8004 agent id. Agent only, active records
    ///         only, and ownership is verified against the registry.
    function linkAgentId(address delegatorAccount, uint256 agentId) external {
        DelegationRecord storage record = _records[delegatorAccount][msg.sender];
        if (record.delegatorAccount == address(0)) revert NoSuchDelegation();
        if (record.revoked) revert AlreadyRevoked();
        if (_isExpired(record)) revert DelegationExpired();
        if (agentId == 0) revert InvalidTerms();
        _verifyAgentId(msg.sender, agentId);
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
        if (_isExpired(record)) return false;
        if (record.spent >= record.cap) return false;
        if (record.callsUsed >= record.maxCalls) return false;
        return true;
    }
}
