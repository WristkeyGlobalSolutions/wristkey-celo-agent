/**
 * Key handling for the Celo leg.
 *
 * Three fresh keys, generated locally on 2026-11-27, each with one role:
 *   - deployer: pays gas, deploys WristKeyAgentHub, funds the demo.
 *   - delegatorOwner: EOA owner of the demo DeleGator smart account; signs
 *     the ERC-7710 leash (stands in for the wallet user signing on-device).
 *   - agent: the agent key; redeems delegations and registers ERC-8004.
 *
 * Private keys live ONLY in <goal>/hidden_files/keys/*.json (chmod 600) and
 * are never committed, never printed, never sent anywhere. Only public
 * addresses are reported (e.g. to Gabriel for funding).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import type { Address, Hex } from 'viem';

export type KeyRole = 'deployer' | 'delegatorOwner' | 'agent';

const HERE = dirname(fileURLToPath(import.meta.url));
/** <goal>/hidden_files/keys — outside the git repo, outside files/. */
export const KEYS_DIR = join(HERE, '..', '..', '..', 'hidden_files', 'keys');

export interface StoredKey {
  role: KeyRole;
  address: Address;
  privateKey: Hex;
  createdAt: string;
  purpose: string;
}

const PURPOSES: Record<KeyRole, string> = {
  deployer: 'Pays gas, deploys WristKeyAgentHub, funds the demo delegator account.',
  delegatorOwner:
    'EOA owner of the demo DeleGator smart account; signs the ERC-7710 leash.',
  agent: 'Agent key: redeems delegations, registers ERC-8004, runs demo payments.',
};

export function keyPath(role: KeyRole): string {
  return join(KEYS_DIR, `${role}.key.json`);
}

/** Load an existing key or generate a fresh one (and store it, chmod 600). */
export function loadOrCreateKey(role: KeyRole): StoredKey {
  mkdirSync(KEYS_DIR, { recursive: true });
  const path = keyPath(role);
  if (existsSync(path)) {
    return JSON.parse(readFileSync(path, 'utf8')) as StoredKey;
  }
  const privateKey = generatePrivateKey();
  const stored: StoredKey = {
    role,
    address: privateKeyToAccount(privateKey).address,
    privateKey,
    createdAt: new Date().toISOString(),
    purpose: PURPOSES[role],
  };
  writeFileSync(path, JSON.stringify(stored, null, 2) + '\n', { mode: 0o600 });
  return stored;
}

export function loadKey(role: KeyRole): StoredKey {
  const path = keyPath(role);
  if (!existsSync(path)) throw new Error(`No key stored for ${role} at ${path}`);
  return JSON.parse(readFileSync(path, 'utf8')) as StoredKey;
}
