/**
 * USER step — "sign the leash" — on Celo.
 *
 * Builds the demo DeleGator smart account for the delegator-owner key,
 * deploys it with a plain owner transaction if it has no code yet, funds
 * it with demo CELO from the deployer, then creates + signs the ERC-7710
 * delegation (the leash) to the agent key:
 *   - scope: native CELO transfer, cap 0.05 CELO total
 *   - caveats: 24h window, max 10 calls, allowlist = [recipient, hub]
 *
 * The signed delegation is saved to hidden_files/delegation.json. The
 * agent can only ever act inside these caveats; the DelegationManager
 * enforces them on-chain.
 *
 * Usage:
 *   RPC_URL=... npx tsx src/delegate.ts [--recipient 0x...]
 */
import { formatEther, parseEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  Implementation,
  ScopeType,
  createDelegation,
  signDelegation,
  toMetaMaskSmartAccount,
  type Delegation,
} from '@metamask/smart-accounts-kit';
import { createCaveatBuilder, hashDelegation } from '@metamask/smart-accounts-kit/utils';
import {
  CHAIN_ID,
  DEMO_CAP_CELO,
  DEMO_HOURS,
  DEMO_MAX_CALLS,
  NATIVE_TOKEN,
  getPublicClient,
  getWalletClient,
  smartAccountEnvironment,
} from './config.js';
import { loadState, saveState, writeJson } from './hub.js';
import { loadKey } from './keys.js';

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main() {
  const rpcUrl = process.env.RPC_URL;
  const deployer = loadKey('deployer');
  const owner = loadKey('delegatorOwner');
  const agent = loadKey('agent');
  const state = loadState();
  if (!state.hubAddress) throw new Error('Hub not deployed yet. Run deployHub first.');
  const hubAddress = state.hubAddress;
  const recipient = (flag(process.argv.slice(2), 'recipient') ??
    deployer.address) as `0x${string}`;

  const publicClient = getPublicClient(rpcUrl);
  const env = smartAccountEnvironment();
  const ownerAccount = privateKeyToAccount(owner.privateKey);
  const agentAddress = agent.address;

  type KitClient = Parameters<typeof toMetaMaskSmartAccount>[0]['client'];
  const smartAccount = await toMetaMaskSmartAccount({
    client: publicClient as unknown as KitClient,
    implementation: Implementation.Hybrid,
    deployParams: [ownerAccount.address, [], [], []],
    deploySalt: '0x',
    signer: { account: ownerAccount },
  });
  console.log(`delegator (smart account): ${smartAccount.address}`);
  console.log(`delegate  (agent key)    : ${agentAddress}`);
  console.log(`hub                       : ${hubAddress}`);
  console.log(`recipient                 : ${recipient}`);

  // Deploy the smart account with a plain owner tx if it has no code yet.
  const code = await publicClient.getCode({ address: smartAccount.address });
  if (!code || code === '0x') {
    const factoryArgs = await smartAccount.getFactoryArgs();
    console.log(`deploying account via factory ${factoryArgs.factory}...`);
    const ownerWallet = getWalletClient(owner.privateKey, rpcUrl);
    const hash = await ownerWallet.sendTransaction({
      to: factoryArgs.factory,
      data: factoryArgs.factoryData,
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    console.log(`account deployed in ${hash} (gas ${receipt.gasUsed})`);
  } else {
    console.log('account already deployed.');
  }
  saveState({ delegatorAccount: smartAccount.address });

  // Fund the account with demo CELO from the deployer (0.1 CELO).
  const acctBalance = await publicClient.getBalance({ address: smartAccount.address });
  const fundAmount = parseEther('0.1');
  if (acctBalance < parseEther('0.05')) {
    const deployerWallet = getWalletClient(deployer.privateKey, rpcUrl);
    const hash = await deployerWallet.sendTransaction({
      to: smartAccount.address,
      value: fundAmount,
    });
    await publicClient.waitForTransactionReceipt({ hash });
    console.log(`funded account with 0.1 CELO (${hash})`);
  } else {
    console.log(`account balance: ${formatEther(acctBalance)} CELO (already funded)`);
  }

  // Build + sign the leash.
  const maxAmount = parseEther(DEMO_CAP_CELO);
  const now = Math.floor(Date.now() / 1000);
  // The redemption may only contain native transfers (the leash's scope),
  // so the allowlist is just the payment recipient. The hub is never a
  // redemption target: the agent registers the delegation and attests
  // payments on the hub with separate direct transactions.
  const caveats = createCaveatBuilder(env)
    .addCaveat('timestamp', {
      afterThreshold: now - 120,
      beforeThreshold: now + DEMO_HOURS * 3600,
    })
    .addCaveat('limitedCalls', { limit: DEMO_MAX_CALLS })
    .addCaveat('allowedTargets', { targets: [recipient] })
    .build();

  const delegation = createDelegation({
    environment: env,
    from: smartAccount.address,
    to: agentAddress,
    scope: { type: ScopeType.NativeTokenTransferAmount, maxAmount },
    caveats,
  });
  const signature = await signDelegation({
    privateKey: owner.privateKey,
    delegation,
    delegationManager: env.DelegationManager as `0x${string}`,
    chainId: CHAIN_ID,
  });
  const signed: Delegation = { ...delegation, signature };
  const delegationHash = hashDelegation(signed);
  const serialized = JSON.stringify(
    signed,
    (_k, v) => (typeof v === 'bigint' ? `bigint:${v.toString()}` : v),
    2,
  );
  writeJson('delegation.json', JSON.parse(serialized));
  writeJson('leash.json', {
    delegator: smartAccount.address,
    delegate: agentAddress,
    token: NATIVE_TOKEN,
    tokenSymbol: 'CELO (native)',
    capCelo: DEMO_CAP_CELO,
    hours: DEMO_HOURS,
    maxCalls: DEMO_MAX_CALLS,
    recipient,
    hub: hubAddress,
    delegationHash,
    createdAt: new Date(now * 1000).toISOString(),
    chainId: CHAIN_ID,
  });
  console.log(`\nleash signed and saved to hidden_files/delegation.json`);
  console.log(`delegation hash: ${delegationHash}`);
  console.log(`\nleash signed and saved to hidden_files/delegation.json`);
  console.log(`- cap:    ${DEMO_CAP_CELO} CELO total`);
  console.log(`- window: ${DEMO_HOURS}h from now`);
  console.log(`- calls:  ${DEMO_MAX_CALLS} redemptions max`);
  console.log(`- allowlist: recipient only (hub is never a redemption target)`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
