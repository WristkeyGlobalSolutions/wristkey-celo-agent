/**
 * AGENT step — execute one scoped payment on Celo.
 *
 * Two on-chain actions, both from the agent EOA:
 *   1. (first run only) hub.registerDelegation(...) — anyone may call it,
 *      but the hub verifies the signed leash against the delegator
 *      account (same check the DelegationManager performs).
 *   2. DelegationManager.redeemDelegations with a single native transfer
 *      (the leash's scope permits nothing else in a redemption).
 *   3. hub.recordPayment(...) — the agent attests the payment on the hub,
 *      inside the leash's cap / call budget / expiry.
 *
 * Guard: local pre-check against the leash (cap / window / calls) using
 * the hub record; the DelegationManager enforces the same on-chain.
 *
 * Usage:
 *   RPC_URL=... npx tsx src/pay.ts [--to 0x...] [--amount 0.01]
 */
import { encodeFunctionData, formatEther, parseEther, type Hex } from 'viem';
import {
  ExecutionMode,
  contracts,
  createExecution,
  type Delegation,
} from '@metamask/smart-accounts-kit';
import {
  CELOSCAN_TX,
  CHAIN_ID,
  DEMO_PAYMENT_CELO,
  getPublicClient,
  getWalletClient,
  smartAccountEnvironment,
} from './config.js';
import {
  appendActivity,
  loadHubArtifact,
  loadState,
  readJson,
} from './hub.js';
import { loadKey } from './keys.js';

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

function deserializeDelegation<T>(raw: string): T {
  return JSON.parse(raw, (_k, v) =>
    typeof v === 'string' && v.startsWith('bigint:')
      ? BigInt(v.slice('bigint:'.length))
      : v,
  ) as T;
}

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000' as Hex;

async function main() {
  const rpcUrl = process.env.RPC_URL;
  const args = process.argv.slice(2);
  const agent = loadKey('agent');
  const deployer = loadKey('deployer');
  const state = loadState();
  if (!state.hubAddress) throw new Error('Hub not deployed yet.');
  if (!state.delegatorAccount) throw new Error('No delegator account. Run delegate first.');
  const hubAddress = state.hubAddress;
  const delegatorAccount = state.delegatorAccount;
  const to = (flag(args, 'to') ?? deployer.address) as Hex;
  const amountRaw = flag(args, 'amount') ?? DEMO_PAYMENT_CELO;
  const amount = parseEther(amountRaw);

  const delegation = readJson<unknown>('delegation.json');
  if (!delegation) throw new Error('No delegation.json. Run delegate first.');
  const signed = deserializeDelegation<Delegation>(JSON.stringify(delegation));
  const leash = readJson<{
    capCelo: string;
    maxCalls: number;
    createdAt: string;
    hours: number;
    delegationHash: Hex;
  }>('leash.json');
  if (!leash) throw new Error('No leash.json. Run delegate first.');

  // Validate local leash/delegation before trusting them (FYEO info):
  // fields, formats, expiry, and that the signed delegation names this
  // agent as delegate and this account as delegator.
  if (!/^0x[0-9a-fA-F]{64}$/.test(leash.delegationHash)) throw new Error('leash.json delegationHash malformed. Refusing.');
  if (!(Number(leash.capCelo) > 0) || !(leash.maxCalls > 0) || !(leash.hours > 0)) {
    throw new Error('leash.json terms invalid. Refusing.');
  }
  const expirySec = Math.floor(new Date(leash.createdAt).getTime() / 1000) + leash.hours * 3600;
  if (!Number.isFinite(expirySec) || expirySec <= Math.floor(Date.now() / 1000)) {
    throw new Error('Leash expired per leash.json. Refusing.');
  }
  const signedAny = signed as unknown as { delegate?: string; delegator?: string };
  if (signedAny.delegate?.toLowerCase() !== agent.address.toLowerCase()) {
    throw new Error('delegation.json delegate != agent key. Refusing.');
  }
  if (signedAny.delegator?.toLowerCase() !== delegatorAccount.toLowerCase()) {
    throw new Error('delegation.json delegator != state delegatorAccount. Refusing.');
  }
  const publicClient = getPublicClient(rpcUrl);
  const rpcChainId = await publicClient.getChainId();
  if (rpcChainId !== CHAIN_ID) {
    throw new Error(`RPC chain ${rpcChainId} != Celo ${CHAIN_ID}. Refusing unvalidated RPC_URL.`);
  }
  const agentWallet = getWalletClient(agent.privateKey, rpcUrl);
  const { abi: hubAbi } = loadHubArtifact();
  const env = smartAccountEnvironment();

  // Hub record present? If not, it gets registered AFTER the first
  // redemption below: the hub only accepts a record once the leash has
  // actually been redeemed (enforcer spent > 0 proves it is real).
  const record = (await publicClient.readContract({
    address: hubAddress,
    abi: hubAbi,
    functionName: 'getDelegation',
    args: [delegatorAccount, agent.address],
  })) as {
    delegatorAccount: Hex;
    spent: bigint;
    callsUsed: bigint;
    cap: bigint;
    maxCalls: bigint;
    expiry: bigint;
    revoked: boolean;
  };
  const firstRun = record.delegatorAccount === ZERO_ADDRESS;
  if (!firstRun) {
    if (record.revoked) throw new Error('Leash revoked on hub record. Refusing.');
    if (record.spent + amount > record.cap) {
      throw new Error(
        `Over cap: spent ${formatEther(record.spent)} + ${amountRaw} > ${formatEther(record.cap)} CELO. Refusing.`,
      );
    }
    if (record.callsUsed + 1n > record.maxCalls) {
      throw new Error('Call budget exhausted. Refusing.');
    }
    console.log(
      `hub record: spent ${formatEther(record.spent)} / ${formatEther(record.cap)} CELO, calls ${record.callsUsed}/${record.maxCalls}`,
    );
  } else {
    console.log('first run: redeeming first, then registering the delegation on the hub.');
  }

  // Redeem: a single native transfer inside the leash.
  const execution = createExecution({ target: to, value: amount, callData: '0x' });
  const redeemCalldata = contracts.DelegationManager.encode.redeemDelegations({
    delegations: [[signed]],
    modes: [ExecutionMode.SingleDefault],
    executions: [[execution]],
  });
  console.log(`agent ${agent.address} redeeming ${amountRaw} CELO -> ${to} ...`);
  const hash = await agentWallet.sendTransaction({
    to: env.DelegationManager as Hex,
    data: redeemCalldata,
  });
  console.log(`redeem tx: ${CELOSCAN_TX}${hash}`);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') {
    console.error('Redemption reverted on-chain.');
    appendActivity({
      action: 'pay',
      chainId: CHAIN_ID,
      fromDelegator: delegatorAccount,
      agent: agent.address,
      to,
      amountCelo: amountRaw,
      txHash: hash,
      celoscan: `${CELOSCAN_TX}${hash}`,
      success: false,
    });
    process.exit(1);
  }
  console.log('PAID.');
  appendActivity({
    action: 'pay',
    chainId: CHAIN_ID,
    fromDelegator: delegatorAccount,
    agent: agent.address,
    to,
    amountCelo: amountRaw,
    txHash: hash,
    celoscan: `${CELOSCAN_TX}${hash}`,
    success: true,
    gasUsed: receipt.gasUsed.toString(),
  });

  // Attest the payment on the hub. On the first run the delegation record
  // is created first (the redemption above is the proof the leash is real).
  if (firstRun) {
    const cap = parseEther(leash.capCelo);
    const expiry = Math.floor(new Date(leash.createdAt).getTime() / 1000) + leash.hours * 3600;
    console.log('registering the delegation on the hub...');
    const hashReg = await agentWallet.writeContract({
      address: hubAddress,
      abi: hubAbi,
      functionName: 'registerDelegation',
      args: [
        delegatorAccount,
        agent.address,
        ZERO_ADDRESS,
        cap,
        expiry,
        leash.maxCalls,
        state.agentId ?? 0,
        leash.delegationHash,
      ],
    });
    const receiptReg = await publicClient.waitForTransactionReceipt({ hash: hashReg });
    if (receiptReg.status !== 'success') {
      throw new Error('hub registerDelegation reverted.');
    }
    console.log(`delegation registered on hub (${CELOSCAN_TX}${hashReg})`);
  }
  const hash2 = await agentWallet.writeContract({
    address: hubAddress,
    abi: hubAbi,
    functionName: 'recordPayment',
    args: [delegatorAccount, ZERO_ADDRESS, amount, to],
  });
  const receipt2 = await publicClient.waitForTransactionReceipt({ hash: hash2 });
  console.log(
    receipt2.status === 'success'
      ? `receipt attested on hub (${CELOSCAN_TX}${hash2})`
      : `hub recordPayment reverted (${CELOSCAN_TX}${hash2}) — payment itself still settled.`,
  );
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
