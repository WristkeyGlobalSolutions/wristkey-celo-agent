/**
 * Register the agent on the ERC-8004 Identity Registry (Celo mainnet).
 *
 * One call: register(agentURI). Mints the ERC-721 identity NFT to the
 * agent key; the tokenId IS the agentId. The agentURI is a data: URI
 * carrying the EIP-8004 registration JSON (no hosting dependency).
 *
 * Flow: register with the template JSON first, then update the file with
 * the real agentId + hub address and call setAgentURI so the on-chain
 * record is complete and discoverable.
 *
 * Usage:
 *   RPC_URL=... npx tsx src/register8004.ts
 */
import { decodeEventLog, parseAbi, type Hex } from 'viem';
import {
  CELOSCAN_ADDRESS,
  CELOSCAN_TX,
  ERC8004_IDENTITY_REGISTRY,
  getPublicClient,
  getWalletClient,
} from './config.js';
import { appendActivity, loadHubArtifact, loadState, saveState, writeJson } from './hub.js';
import { loadKey } from './keys.js';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

const identityAbi = parseAbi([
  'function register(string agentURI) returns (uint256)',
  'function setAgentURI(uint256 agentId, string newURI)',
  'function ownerOf(uint256 tokenId) view returns (address)',
  'function tokenURI(uint256 tokenId) view returns (string)',
  'event Registered(uint256 indexed agentId, string agentURI, address indexed owner)',
]);

function buildAgentUri(agentId: number | null): string {
  const template = JSON.parse(
    readFileSync(join(HERE, 'registration-template.json'), 'utf8'),
  );
  const state = loadState();
  const agent = loadKey('agent');
  template.registrations = [
    {
      name: 'celo',
      chainId: 42220,
      address: agent.address,
      agentId: agentId ?? undefined,
    },
  ];
  template.agentWallet = agent.address;
  if (state.hubAddress) {
    template.services = [
      {
        name: 'wristkey-scoped-payments',
        endpoint: `https://celoscan.io/address/${state.hubAddress}`,
        description:
          'WristKey scoped-delegation payment hub on Celo: discovery and audit registry for ERC-7710 agent payments.',
      },
    ];
  }
  const json = JSON.stringify(template);
  return `data:application/json;base64,${Buffer.from(json).toString('base64')}`;
}

async function main() {
  const rpcUrl = process.env.RPC_URL;
  const agent = loadKey('agent');
  const publicClient = getPublicClient(rpcUrl);
  const walletClient = getWalletClient(agent.privateKey, rpcUrl);
  const state = loadState();

  if (state.agentId) {
    const owner = (await publicClient.readContract({
      address: ERC8004_IDENTITY_REGISTRY,
      abi: identityAbi,
      functionName: 'ownerOf',
      args: [BigInt(state.agentId)],
    })) as Hex;
    console.log(`agent already registered: ERC-8004 id ${state.agentId} (owner ${owner})`);
    console.log(
      `https://erc-8004.quicknode.com/networks/celo-mainnet/agents/${state.agentId}`,
    );
    return;
  }

  const uri = buildAgentUri(null);
  console.log(`agent ${agent.address} registering on ERC-8004...`);
  const hash = await walletClient.writeContract({
    address: ERC8004_IDENTITY_REGISTRY,
    abi: identityAbi,
    functionName: 'register',
    args: [uri],
  });
  console.log(`register tx: ${CELOSCAN_TX}${hash}`);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error('ERC-8004 registration reverted.');

  let agentId: bigint | null = null;
  for (const log of receipt.logs) {
    try {
      const decoded = decodeEventLog({
        abi: identityAbi,
        data: log.data,
        topics: log.topics,
        eventName: 'Registered',
      });
      agentId = (decoded.args as { agentId: bigint }).agentId;
    } catch {
      // Not the Registered event.
    }
  }
  if (agentId === null) throw new Error('Registered event not found in receipt.');
  console.log(`ERC-8004 agent id: ${agentId}`);
  console.log(`https://erc-8004.quicknode.com/networks/celo-mainnet/agents/${agentId}`);
  saveState({ agentId: Number(agentId), agent8004TxHash: hash });
  appendActivity({
    action: 'erc8004-register',
    chainId: 42220,
    agent: agent.address,
    agentId: Number(agentId),
    txHash: hash,
    celoscan: `${CELOSCAN_TX}${hash}`,
    success: true,
  });

  // Update the registration file with the real agentId and point the
  // on-chain URI at it.
  const finalUri = buildAgentUri(Number(agentId));
  const hash2 = await walletClient.writeContract({
    address: ERC8004_IDENTITY_REGISTRY,
    abi: identityAbi,
    functionName: 'setAgentURI',
    args: [agentId, finalUri],
  });
  await publicClient.waitForTransactionReceipt({ hash: hash2 });
  console.log(`agent URI updated with id ${agentId} (${CELOSCAN_TX}${hash2})`);

  // Link the ERC-8004 id to the hub delegation record (agent calls its
  // own record directly).
  if (state.delegatorAccount && state.hubAddress) {
    const { abi: hubAbi } = loadHubArtifact();
    const hash3 = await walletClient.writeContract({
      address: state.hubAddress,
      abi: hubAbi,
      functionName: 'linkAgentId',
      args: [state.delegatorAccount, agentId],
    });
    const receipt3 = await publicClient.waitForTransactionReceipt({ hash: hash3 });
    console.log(
      receipt3.status === 'success'
        ? `agent id linked on hub (${CELOSCAN_TX}${hash3})`
        : `hub linkAgentId reverted (${CELOSCAN_TX}${hash3}) — ERC-8004 registration itself stands.`,
    );
  }
  writeJson('erc8004.json', {
    agentId: Number(agentId),
    agent: agent.address,
    registry: ERC8004_IDENTITY_REGISTRY,
    registerTx: hash,
    setUriTx: hash2,
    globalId: `eip155:42220:${ERC8004_IDENTITY_REGISTRY}:${agentId}`,
    explorer: `https://erc-8004.quicknode.com/networks/celo-mainnet/agents/${agentId}`,
    celoscan: `${CELOSCAN_ADDRESS}${ERC8004_IDENTITY_REGISTRY}`,
  });
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
