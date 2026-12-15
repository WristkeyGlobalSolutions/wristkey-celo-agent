/**
 * Key handling for the Celo leg.
 *
 * Three fresh keys, generated locally on 2026-11-27, each with one role:
 *   - deployer: pays gas, deploys WristKeyAgentHub, funds the demo.
 *   - delegatorOwner: EOA owner of the demo DeleGator smart account; signs
 *     the ERC-7710 leash (stands in for the wallet user signing on-device).
 *   - agent: the agent key; redeems delegations and registers ERC-8004.
 *
 * Private keys live ONLY in <goal>/hidden_files/keys/*.json, AES-256-GCM
 * encrypted under WRISTKEY_KEY_PASSPHRASE (chmod 600), and
 * are never committed, never printed, never sent anywhere. Only public
 * addresses are reported (e.g. to Gabriel for funding).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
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

/**
 * At-rest encryption (FYEO info finding: plaintext keys). New keys are
 * stored AES-256-GCM encrypted under a scrypt-derived key from
 * WRISTKEY_KEY_PASSPHRASE; creating a key without it is refused.
 * Legacy plaintext files still load, and are migrated to encrypted
 * form on first load when the passphrase is set.
 */
interface EncryptedKeyFile {
  encrypted: true;
  role: KeyRole;
  address: Address;
  createdAt: string;
  purpose: string;
  salt: string;
  iv: string;
  tag: string;
  ciphertext: string;
}

function passphrase(): string | undefined {
  return process.env.WRISTKEY_KEY_PASSPHRASE || undefined;
}

function deriveKey(pass: string, salt: Buffer): Buffer {
  return scryptSync(pass, salt, 32);
}

function writeKeyFile(path: string, stored: StoredKey): void {
  const pass = passphrase();
  if (!pass) {
    throw new Error(
      'WRISTKEY_KEY_PASSPHRASE not set: refusing to write a plaintext private key.',
    );
  }
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(pass, salt), iv);
  const ciphertext = Buffer.concat([
    cipher.update(stored.privateKey, 'utf8'),
    cipher.final(),
  ]);
  const file: EncryptedKeyFile = {
    encrypted: true,
    role: stored.role,
    address: stored.address,
    createdAt: stored.createdAt,
    purpose: stored.purpose,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
  writeFileSync(path, JSON.stringify(file, null, 2) + '\n', { mode: 0o600 });
}

function readKeyFile(path: string): StoredKey {
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  if (raw.encrypted) {
    const pass = passphrase();
    if (!pass) throw new Error(`Key at ${path} is encrypted; set WRISTKEY_KEY_PASSPHRASE.`);
    const decipher = createDecipheriv(
      'aes-256-gcm',
      deriveKey(pass, Buffer.from(raw.salt, 'base64')),
      Buffer.from(raw.iv, 'base64'),
    );
    decipher.setAuthTag(Buffer.from(raw.tag, 'base64'));
    const privateKey = Buffer.concat([
      decipher.update(Buffer.from(raw.ciphertext, 'base64')),
      decipher.final(),
    ]).toString('utf8') as Hex;
    return { role: raw.role, address: raw.address, privateKey, createdAt: raw.createdAt, purpose: raw.purpose };
  }
  const legacy = raw as StoredKey;
  if (passphrase()) writeKeyFile(path, legacy); // migrate plaintext -> encrypted
  return legacy;
}

/** Load an existing key or generate a fresh one (encrypted, chmod 600). */
export function loadOrCreateKey(role: KeyRole): StoredKey {
  mkdirSync(KEYS_DIR, { recursive: true, mode: 0o700 });
  const path = keyPath(role);
  if (existsSync(path)) return readKeyFile(path);
  const privateKey = generatePrivateKey();
  const stored: StoredKey = {
    role,
    address: privateKeyToAccount(privateKey).address,
    privateKey,
    createdAt: new Date().toISOString(),
    purpose: PURPOSES[role],
  };
  writeKeyFile(path, stored);
  return stored;
}

export function loadKey(role: KeyRole): StoredKey {
  const path = keyPath(role);
  if (!existsSync(path)) throw new Error(`No key stored for ${role} at ${path}`);
  return readKeyFile(path);
}
