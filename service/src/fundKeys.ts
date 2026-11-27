/**
 * Fund the other local keys from the deployer (mainnet only; on a fork
 * the keys are funded with anvil_setBalance instead).
 *
 * Sends 0.5 CELO to the delegator-owner key (pays the smart-account
 * deployment) and 0.5 CELO to the agent key (pays redemptions, hub calls,
 * ERC-8004 registration). No-ops when a key already holds >= 0.3 CELO.
 *
 * Usage: RPC_URL=... npx tsx src/fundKeys.ts
 */
import { formatEther, parseEther } from 'viem';
import { getPublicClient, getWalletClient } from './config.js';
import { loadKey } from './keys.js';

async function main() {
  const rpcUrl = process.env.RPC_URL;
  const deployer = loadKey('deployer');
  const publicClient = getPublicClient(rpcUrl);
  const walletClient = getWalletClient(deployer.privateKey, rpcUrl);

  for (const role of ['delegatorOwner', 'agent'] as const) {
    const key = loadKey(role);
    const balance = await publicClient.getBalance({ address: key.address });
    if (balance >= parseEther('0.3')) {
      console.log(`${role} ${key.address}: ${formatEther(balance)} CELO (already funded)`);
      continue;
    }
    const hash = await walletClient.sendTransaction({
      to: key.address,
      value: parseEther('0.5'),
    });
    await publicClient.waitForTransactionReceipt({ hash });
    console.log(`${role} ${key.address}: funded with 0.5 CELO (${hash})`);
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
