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

contract WristKeyAgentHubTest is Test {
    WristKeyAgentHub hub;
    MockSpentEnforcer spentEnforcer;
    MockCallsEnforcer callsEnforcer;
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
        hub = new WristKeyAgentHub(
            delegationManager, address(spentEnforcer), address(callsEnforcer)
        );
        delegatorAccount = vm.addr(delegatorKey);
    }

    /// Simulate the leash having been redeemed once on the DelegationManager.
    function _redeemOnce() internal {
        spentEnforcer.setSpent(delegationManager, delegationHash, 0.01 ether);
        callsEnforcer.setCalls(delegationManager, delegationHash, 1);
    }

    function _register() internal {
        _redeemOnce();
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
}
