/**
 * Read-only status of the Celo leg: hub record, balances, ERC-8004 id,
 * and the activity log. Prints CeloScan links for everything verifiable.
 *
 * Usage: RPC_URL=... npx tsx src/status.ts
 */
import { formatEther } from 'viem';
import {
  CELOSCAN_ADDRESS,
  CELOSCAN_TX,
  ERC8004_IDENTITY_REGISTRY,
  getPublicClient,
} from './config.js';
import { loadHubArtifact, loadState, readJson } from './hub.js';
import { loadKey } from './keys.js';

async function main() {
  const rpcUrl = process.env.RPC_URL;
  const publicClient = getPublicClient(rpcUrl);
  const state = loadState();
  const deployer = loadKey('deployer');
  const agent = loadKey('agent');

  console.log('--- Celo leg status (chain 42220) ---');
  const depBal = await publicClient.getBalance({ address: deployer.address });
  console.log(`deployer ${deployer.address}: ${formatEther(depBal)} CELO`);
  const agentBal = await publicClient.getBalance({ address: agent.address });
  console.log(`agent    ${agent.address}: ${formatEther(agentBal)} CELO`);

  if (state.hubAddress) {
    console.log(`hub      ${state.hubAddress} (${CELOSCAN_ADDRESS}${state.hubAddress})`);
    if (state.delegatorAccount) {
      const { abi } = loadHubArtifact();
      const record = (await publicClient.readContract({
        address: state.hubAddress,
        abi,
        functionName: 'getDelegation',
        args: [state.delegatorAccount, agent.address],
      })) as Record<string, unknown>;
      console.log(`delegator account ${state.delegatorAccount}`);
      console.log(
        `  record: spent ${formatEther((record.spent as bigint) ?? 0n)} / cap ${formatEther((record.cap as bigint) ?? 0n)} CELO, calls ${(record.callsUsed as bigint) ?? 0n}/${(record.maxCalls as bigint) ?? 0n}, revoked=${record.revoked}, agentId=${record.agentId}`,
      );
      const acctBal = await publicClient.getBalance({ address: state.delegatorAccount });
      console.log(`  account balance: ${formatEther(acctBal)} CELO`);
    }
  } else {
    console.log('hub: NOT DEPLOYED yet (run deployHub).');
  }

  if (state.agentId) {
    console.log(`ERC-8004 agent id: ${state.agentId} (registry ${ERC8004_IDENTITY_REGISTRY})`);
    console.log(`  https://erc-8004.quicknode.com/networks/celo-mainnet/agents/${state.agentId}`);
  } else {
    console.log('ERC-8004: not registered yet (run register8004).');
  }

  const activity = readJson<unknown[]>('activity-log.json') ?? [];
  console.log(`activity log: ${activity.length} entries (hidden_files/activity-log.json)`);
  for (const entry of activity.slice(-5)) {
    const e = entry as Record<string, unknown>;
    console.log(`  - ${e.action} ${e.txHash ? CELOSCAN_TX + e.txHash : ''}`);
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
