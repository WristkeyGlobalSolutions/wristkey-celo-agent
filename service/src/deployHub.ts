/**
 * Deploy WristKeyAgentHub to Celo mainnet (or a local fork for dry runs).
 *
 * FUNDING GATE: if the deployer holds less than 0.5 CELO the script stops
 * and prints the exact funding request — it never spends anyone else's
 * funds and never proceeds unfunded. The deployer key is fresh and local;
 * only its public address is reported.
 *
 * Usage:
 *   RPC_URL=https://rpc.ankr.com/celo npx tsx src/deployHub.ts
 *   RPC_URL=http://127.0.0.1:8545 npx tsx src/deployHub.ts   (anvil fork)
 */
import { formatEther, parseEther } from 'viem';
import {
  CELOSCAN_ADDRESS,
  CELOSCAN_TX,
  CHAIN_ID,
  DELEGATION_MANAGER,
  ERC8004_IDENTITY_REGISTRY,
  LIMITED_CALLS_ENFORCER,
  NATIVE_TRANSFER_ENFORCER,
  getPublicClient,
  getWalletClient,
} from './config.js';
import { loadHubArtifact, loadState, saveState } from './hub.js';
import { loadKey } from './keys.js';

const MIN_DEPLOYER_BALANCE = parseEther('0.5');

async function main() {
  const rpcUrl = process.env.RPC_URL;
  const deployer = loadKey('deployer');
  const publicClient = getPublicClient(rpcUrl);
  const walletClient = getWalletClient(deployer.privateKey, rpcUrl);

  const chainId = await publicClient.getChainId();
  if (chainId !== CHAIN_ID) throw new Error(`RPC chain ${chainId} != Celo ${CHAIN_ID}. Refusing.`);
  const balance = await publicClient.getBalance({ address: deployer.address });
  console.log(`deployer : ${deployer.address}`);
  console.log(`balance  : ${formatEther(balance)} CELO`);
  if (balance < MIN_DEPLOYER_BALANCE) {
    console.log('');
    console.log('FUNDING NEEDED — deployment paused.');
    console.log(`Send at least 2 CELO to ${deployer.address} on Celo mainnet`);
    console.log('(covers hub deploy + account deploy + ERC-8004 registration +');
    console.log(' demo payments + gas buffer; unused CELO stays in this wallet).');
    console.log('This deployer key is fresh, generated locally for this build only.');
    process.exit(2);
  }

  const existing = loadState();
  if (existing.hubAddress) {
    const code = await publicClient.getCode({ address: existing.hubAddress });
    if (code && code !== '0x') {
      console.log(`hub already deployed: ${existing.hubAddress}`);
      console.log(`${CELOSCAN_ADDRESS}${existing.hubAddress}`);
      return;
    }
  }

  const { abi, bytecode } = loadHubArtifact();
  console.log('deploying WristKeyAgentHub...');
  const hash = await walletClient.deployContract({
    abi,
    bytecode,
    args: [DELEGATION_MANAGER, NATIVE_TRANSFER_ENFORCER, LIMITED_CALLS_ENFORCER, ERC8004_IDENTITY_REGISTRY],
  });
  console.log(`deploy tx: ${CELOSCAN_TX}${hash}`);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  const hubAddress = receipt.contractAddress;
  if (!hubAddress) throw new Error('No contract address in receipt.');
  const gasCost = receipt.gasUsed * (receipt.effectiveGasPrice ?? 0n);
  console.log(`hub deployed: ${hubAddress}`);
  console.log(`gas used: ${receipt.gasUsed} (${formatEther(gasCost)} CELO)`);
  console.log(`${CELOSCAN_ADDRESS}${hubAddress}`);
  saveState({ hubAddress, hubTxHash: hash, hubDeployedAt: new Date().toISOString() });
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
