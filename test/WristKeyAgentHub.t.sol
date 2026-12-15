// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "../src/WristKeyAgentHub.sol";

contract MockSpentEnforcer {
    mapping(address => mapping(bytes32 => uint256)) public spentMap;

    function setSpent(address dm, bytes32 h, uint256 v) external {
        spentMap[dm][h] = v;
    }
}

contract MockCallsEnforcer {
    mapping(address => mapping(bytes32 => uint256)) public callCounts;

    function setCalls(address dm, bytes32 h, uint256 v) external {
        callCounts[dm][h] = v;
    }
}

contract Mock8004Registry {
    mapping(uint256 => address) public ownerOf;
    function setOwner(uint256 id, address o) external { ownerOf[id] = o; }
}

contract WristKeyAgentHubTest is Test {
    WristKeyAgentHub hub;
    MockSpentEnforcer spentEnforcer;
    MockCallsEnforcer callsEnforcer;
    Mock8004Registry registry;
    address delegationManager = address(0xDB9B);

    uint256 delegatorKey = 0xA11CE;
    address delegatorAccount;
    address agent = address(0xA6E17);
    address recipient = address(0x9EC1);
    address cUsd = 0x765DE816845861e75A25fCA122bb6898B8B1282a;

    bytes32 delegationHash = keccak256("wristkey-demo-leash");
    uint256 constant CAP = 0.05 ether;
    uint256 constant MAX_CALLS = 10;

    function setUp() public {
        spentEnforcer = new MockSpentEnforcer();
        callsEnforcer = new MockCallsEnforcer();
        registry = new Mock8004Registry();
        hub = new WristKeyAgentHub(
            delegationManager, address(spentEnforcer), address(callsEnforcer), address(registry)
        );
        delegatorAccount = vm.addr(delegatorKey);
    }

    /// Simulate the leash having been redeemed once on the DelegationManager.
    function _redeemOnce() internal {
        spentEnforcer.setSpent(delegationManager, delegationHash, CAP);
        callsEnforcer.setCalls(delegationManager, delegationHash, MAX_CALLS);
    }

    function _register() internal {
        _redeemOnce();
        vm.prank(agent);
        hub.registerDelegation(
            delegatorAccount,
            agent,
            address(0),
            CAP,
            block.timestamp + 1 days,
            MAX_CALLS,
            0,
            delegationHash
        );
    }

    function testRegisterDelegationRequiresRedemption() public {
        vm.expectRevert(WristKeyAgentHub.DelegationNotRedeemed.selector);
        vm.prank(agent);
        hub.registerDelegation(
            delegatorAccount,
            agent,
            address(0),
            CAP,
            block.timestamp + 1 days,
            MAX_CALLS,
            0,
            delegationHash
        );
    }

    function testRegisterDelegationAfterRedemption() public {
        _register();
        WristKeyAgentHub.DelegationRecord memory r = hub.getDelegation(delegatorAccount, agent);
        assertEq(r.delegatorAccount, delegatorAccount);
        assertEq(r.agent, agent);
        assertEq(r.cap, CAP);
        assertEq(r.maxCalls, MAX_CALLS);
        assertEq(r.delegationHash, delegationHash);
        assertFalse(r.revoked);
        assertTrue(hub.isActive(delegatorAccount, agent));
    }

    function testRegisterDelegationTwiceReverts() public {
        _register();
        vm.expectRevert(WristKeyAgentHub.AlreadyRegistered.selector);
        vm.prank(agent);
        hub.registerDelegation(
            delegatorAccount,
            agent,
            address(0),
            CAP,
            block.timestamp + 1 days,
            MAX_CALLS,
            0,
            delegationHash
        );
    }

    function testRecordPaymentAccumulates() public {
        _register();
        vm.prank(agent);
        hub.recordPayment(delegatorAccount, address(0), 0.01 ether, recipient);
        WristKeyAgentHub.DelegationRecord memory r = hub.getDelegation(delegatorAccount, agent);
        assertEq(r.spent, 0.01 ether);
        assertEq(r.callsUsed, 1);
        assertTrue(hub.isActive(delegatorAccount, agent));
    }

    function testRecordPaymentOnlyAgent() public {
        _register();
        vm.prank(recipient);
        vm.expectRevert(WristKeyAgentHub.NoSuchDelegation.selector);
        hub.recordPayment(delegatorAccount, address(0), 0.01 ether, recipient);
    }

    function testRecordPaymentOverCapReverts() public {
        _register();
        vm.prank(agent);
        vm.expectRevert(WristKeyAgentHub.CapExceeded.selector);
        hub.recordPayment(delegatorAccount, address(0), CAP + 1, recipient);
    }

    function testRecordPaymentOverCallsReverts() public {
        _redeemOnce();
        callsEnforcer.setCalls(delegationManager, delegationHash, 1);
        vm.prank(agent);
        hub.registerDelegation(
            delegatorAccount,
            agent,
            address(0),
            CAP,
            block.timestamp + 1 days,
            1,
            0,
            delegationHash
        );
        vm.prank(agent);
        hub.recordPayment(delegatorAccount, address(0), 0.01 ether, recipient);
        vm.prank(agent);
        vm.expectRevert(WristKeyAgentHub.CallBudgetExceeded.selector);
        hub.recordPayment(delegatorAccount, address(0), 0.01 ether, recipient);
    }

    function testRecordPaymentAfterExpiryReverts() public {
        _register();
        vm.warp(block.timestamp + 2 days);
        vm.prank(agent);
        vm.expectRevert(WristKeyAgentHub.DelegationExpired.selector);
        hub.recordPayment(delegatorAccount, address(0), 0.01 ether, recipient);
        assertFalse(hub.isActive(delegatorAccount, agent));
    }

    function testRecordPaymentWrongTokenReverts() public {
        _register();
        vm.prank(agent);
        vm.expectRevert(WristKeyAgentHub.TokenMismatch.selector);
        hub.recordPayment(delegatorAccount, cUsd, 0.01 ether, recipient);
    }

    function testRecordPaymentUnknownDelegationReverts() public {
        vm.prank(agent);
        vm.expectRevert(WristKeyAgentHub.NoSuchDelegation.selector);
        hub.recordPayment(delegatorAccount, address(0), 0.01 ether, recipient);
    }

    function testRevokeBlocksPayments() public {
        _register();
        vm.prank(agent);
        hub.revokeDelegation(delegatorAccount, agent);
        assertFalse(hub.isActive(delegatorAccount, agent));
        vm.prank(agent);
        vm.expectRevert(WristKeyAgentHub.AlreadyRevoked.selector);
        hub.recordPayment(delegatorAccount, address(0), 0.01 ether, recipient);
    }

    function testRevokeByStrangerReverts() public {
        _register();
        vm.prank(recipient);
        vm.expectRevert(WristKeyAgentHub.NotDelegatorOrAgent.selector);
        hub.revokeDelegation(delegatorAccount, agent);
    }

    function testLinkAgentId() public {
        _register();
        registry.setOwner(12345, agent);
        vm.prank(agent);
        hub.linkAgentId(delegatorAccount, 12345);
        WristKeyAgentHub.DelegationRecord memory r = hub.getDelegation(delegatorAccount, agent);
        assertEq(r.agentId, 12345);
    }

    function testSpentToCapDeactivates() public {
        _register();
        vm.prank(agent);
        hub.recordPayment(delegatorAccount, address(0), CAP, recipient);
        assertFalse(hub.isActive(delegatorAccount, agent));
    }

    function testStrangerCannotRegisterOrSquat() public {
        _redeemOnce();
        vm.prank(recipient);
        vm.expectRevert(WristKeyAgentHub.OnlyRecordedAgent.selector);
        hub.registerDelegation(delegatorAccount, agent, address(0), CAP,
            block.timestamp + 1 days, MAX_CALLS, 0, delegationHash);
    }

    function testHashCannotBeReusedByAnotherPair() public {
        _register();
        address otherAgent = address(0xBEEF);
        vm.prank(otherAgent);
        vm.expectRevert(WristKeyAgentHub.HashAlreadyUsed.selector);
        hub.registerDelegation(delegatorAccount, otherAgent, address(0), CAP,
            block.timestamp + 1 days, MAX_CALLS, 0, delegationHash);
    }

    function testReRegisterAfterRevoke() public {
        _register();
        vm.prank(agent);
        hub.revokeDelegation(delegatorAccount, agent);
        vm.prank(agent);
        hub.registerDelegation(delegatorAccount, agent, address(0), CAP,
            block.timestamp + 2 days, MAX_CALLS, 0, delegationHash);
        assertTrue(hub.isActive(delegatorAccount, agent));
    }

    function testUnrevokeOnlyDelegator() public {
        _register();
        vm.prank(agent);
        hub.revokeDelegation(delegatorAccount, agent);
        vm.prank(agent);
        vm.expectRevert(WristKeyAgentHub.NotDelegator.selector);
        hub.unrevokeDelegation(delegatorAccount, agent);
        vm.prank(delegatorAccount);
        hub.unrevokeDelegation(delegatorAccount, agent);
        assertTrue(hub.isActive(delegatorAccount, agent));
    }

    function testDelegatorOwnerCanRevoke() public {
        _register();
        address ownerEoa = address(0x0B0B);
        vm.prank(delegatorAccount);
        hub.setDelegatorOwner(agent, ownerEoa);
        vm.prank(ownerEoa);
        hub.revokeDelegation(delegatorAccount, agent);
        assertFalse(hub.isActive(delegatorAccount, agent));
    }

    function testLinkAgentIdRevokedAndUnverifiedRevert() public {
        _register();
        vm.prank(agent);
        vm.expectRevert(WristKeyAgentHub.AgentIdNotOwned.selector);
        hub.linkAgentId(delegatorAccount, 999);
        registry.setOwner(999, agent);
        vm.prank(agent);
        hub.revokeDelegation(delegatorAccount, agent);
        vm.prank(agent);
        vm.expectRevert(WristKeyAgentHub.AlreadyRevoked.selector);
        hub.linkAgentId(delegatorAccount, 999);
    }

    function testExpiryExactSecondReverts() public {
        _register();
        vm.warp(block.timestamp + 1 days);
        vm.prank(agent);
        vm.expectRevert(WristKeyAgentHub.DelegationExpired.selector);
        hub.recordPayment(delegatorAccount, address(0), 0.01 ether, recipient);
    }

    function testRecordPaymentAboveProofReverts() public {
        _register();
        spentEnforcer.setSpent(delegationManager, delegationHash, 0.005 ether);
        vm.prank(agent);
        vm.expectRevert(WristKeyAgentHub.ProofBelowAttestation.selector);
        hub.recordPayment(delegatorAccount, address(0), 0.01 ether, recipient);
    }

    function testRotateAgent() public {
        _register();
        address newAgent = address(0xCAFE);
        vm.prank(delegatorAccount);
        hub.rotateAgent(delegatorAccount, agent, newAgent);
        assertTrue(hub.isActive(delegatorAccount, newAgent));
        assertFalse(hub.isActive(delegatorAccount, agent));
    }

    function testSetProofAddressesOnlyOwner() public {
        vm.prank(recipient);
        vm.expectRevert(WristKeyAgentHub.NotOwner.selector);
        hub.setProofAddresses(delegationManager, address(spentEnforcer), address(callsEnforcer));
        hub.setProofAddresses(delegationManager, address(spentEnforcer), address(callsEnforcer));
    }
}
