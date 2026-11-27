/**
 * Celo leg of the WristKey scoped-delegation agent infrastructure.
 *
 * Chain: Celo mainnet (42220). Ethereum/Base remains the WGS foundation;
 * this is a grant-funded leg for the Prezenti Frontier pool, reusing the
 * ERC-7710 leash design from the wallet app (caps, allowlists, expiry,
 * revocation; signing on-device / by the owner key; WGS never takes custody).
 *
 * No bundler is needed on this leg: the agent is an EOA that calls
 * DelegationManager.redeemDelegations directly, and the delegator smart
 * account is deployed by a plain owner transaction to the SimpleFactory.
 */
import { createPublicClient, createWalletClient, http, type Address, type Hex } from 'viem';
import { celo } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { getSmartAccountsEnvironment } from '@metamask/smart-accounts-kit';

export const CHAIN = celo; // 42220
export const CHAIN_ID = 42220;

/** Public Celo RPCs, in preference order (forno timed out on 2026-11-27). */
export const RPC_URLS = [
  'https://rpc.ankr.com/celo',
  'https://celo.drpc.org',
];

export const CELOSCAN_TX = 'https://celoscan.io/tx/';
export const CELOSCAN_ADDRESS = 'https://celoscan.io/address/';

/** Verified on Celo mainnet 2026-11-27 (eth_getCode non-empty). */
export const DELEGATION_MANAGER: Address =
  '0xdb9B1e94B5b69Df7e401DDbedE43491141047dB3';
/** Caveat enforcers the hub reads as proof a leash was redeemed. */
export const NATIVE_TRANSFER_ENFORCER: Address =
  '0xF71af580b9c3078fbc2BBF16FbB8EEd82b330320';
export const LIMITED_CALLS_ENFORCER: Address =
  '0x04658B29F6b82ed55274221a06Fc97D318E25416';
export const ERC8004_IDENTITY_REGISTRY: Address =
  '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432';
export const SELF_AGENT_REGISTRY: Address =
  '0xaC3DF9ABf80d0F5c020C06B04Cced27763355944';
/** cUSD (Mento dollar), 18 decimals — verified symbol/decimals 2026-11-27. */
export const CUSD: Address = '0x765DE816845861e75A25fCA122bb6898B8B1282a';
/** Native CELO is the demo payment token (address(0) in hub records). */
export const NATIVE_TOKEN: Address = '0x0000000000000000000000000000000000000000';

export function smartAccountEnvironment() {
  return getSmartAccountsEnvironment(CHAIN_ID);
}

export function getPublicClient(rpcUrl = RPC_URLS[0]) {
  return createPublicClient({ chain: CHAIN, transport: http(rpcUrl) });
}

export function getWalletClient(privateKey: Hex, rpcUrl = RPC_URLS[0]) {
  const account = privateKeyToAccount(privateKey);
  return createWalletClient({ account, chain: CHAIN, transport: http(rpcUrl) });
}

export function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing env var ${name}.`);
  return v;
}

/** Demo leash defaults: 0.05 CELO total / 24h / 10 calls. */
export const DEMO_CAP_CELO = '0.05';
export const DEMO_HOURS = 24;
export const DEMO_MAX_CALLS = 10;
export const DEMO_PAYMENT_CELO = '0.01';
