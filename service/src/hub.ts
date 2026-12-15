/**
 * WristKeyAgentHub artifact + deployment-state helpers.
 * The hub ABI is read from the Foundry build output so it can never drift
 * from the deployed contract. Deployment state lives in hidden_files/
 * (never in files/, never committed with keys).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Address, Hex } from 'viem';

const HERE = dirname(fileURLToPath(import.meta.url));
export const STATE_DIR = join(HERE, '..', '..', '..', 'hidden_files');
export const HUB_ARTIFACT = join(
  HERE,
  '..',
  '..',
  'out',
  'WristKeyAgentHub.sol',
  'WristKeyAgentHub.json',
);

export interface DeploymentState {
  hubAddress?: Address;
  hubTxHash?: Hex;
  hubDeployedAt?: string;
  delegatorAccount?: Address;
  agentId?: number;
  agent8004TxHash?: Hex;
}

export function loadHubArtifact(): { abi: unknown[]; bytecode: Hex } {
  const raw = JSON.parse(readFileSync(HUB_ARTIFACT, 'utf8'));
  return { abi: raw.abi as unknown[], bytecode: raw.bytecode.object as Hex };
}

export function loadState(): DeploymentState {
  const path = join(STATE_DIR, 'celo-leg-state.json');
  if (!existsSync(path)) return {};
  return JSON.parse(readFileSync(path, 'utf8')) as DeploymentState;
}

export function saveState(patch: Partial<DeploymentState>): DeploymentState {
  mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
  const next = { ...loadState(), ...patch };
  writeFileSync(
    join(STATE_DIR, 'celo-leg-state.json'),
    JSON.stringify(next, null, 2) + '\n',
    { mode: 0o600 },
  );
  return next;
}

export function appendActivity(entry: Record<string, unknown>): void {
  mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
  const path = join(STATE_DIR, 'activity-log.json');
  const log: unknown[] = existsSync(path)
    ? (JSON.parse(readFileSync(path, 'utf8')) as unknown[])
    : [];
  log.push({ at: new Date().toISOString(), ...entry });
  writeFileSync(path, JSON.stringify(log, null, 2) + '\n', { mode: 0o600 });
}

export function writeJson(name: string, value: unknown): void {
  mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
  // delegation.json is a signed bearer credential: owner-only perms.
  writeFileSync(join(STATE_DIR, name), JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
}

export function readJson<T>(name: string): T | null {
  const path = join(STATE_DIR, name);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}
