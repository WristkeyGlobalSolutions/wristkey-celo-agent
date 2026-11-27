/**
 * Full demo run, in order. Each step is idempotent and safe to re-run:
 *   1. deployHub    — deploys WristKeyAgentHub (funding gate: exits code 2
 *                      with the funding request if the deployer is short)
 *   2. delegate     — deploys + funds the demo DeleGator account, signs leash
 *   3. pay x3       — three scoped 0.01 CELO agent payments via redemption
 *   4. register8004 — ERC-8004 identity NFT for the agent
 *   5. status       — prints the verifiable state + CeloScan links
 *
 * Self Protocol Agent ID is NOT in this script: it needs Gabriel to scan
 * his passport/ID in the Self app (one-time, ~5-15 min). See the run log.
 *
 * Usage:
 *   RPC_URL=https://rpc.ankr.com/celo npx tsx src/runDemo.ts
 *   RPC_URL=http://127.0.0.1:8545 npx tsx src/runDemo.ts   (anvil fork)
 */
import { spawnSync } from 'node:child_process';

const steps: Array<{ name: string; file: string; args: string[] }> = [
  { name: 'deploy hub', file: 'deployHub.ts', args: [] },
  { name: 'fund keys', file: 'fundKeys.ts', args: [] },
  { name: 'sign leash', file: 'delegate.ts', args: [] },
  { name: 'payment 1/3', file: 'pay.ts', args: ['--amount', '0.01'] },
  { name: 'payment 2/3', file: 'pay.ts', args: ['--amount', '0.01'] },
  { name: 'payment 3/3', file: 'pay.ts', args: ['--amount', '0.01'] },
  { name: 'ERC-8004 register', file: 'register8004.ts', args: [] },
  { name: 'status', file: 'status.ts', args: [] },
];

for (const step of steps) {
  console.log(`\n===== ${step.name} =====`);
  const r = spawnSync(
    'npx',
    ['tsx', `src/${step.file}`, ...step.args],
    { stdio: 'inherit', env: process.env },
  );
  if (r.status !== 0) {
    console.error(`\nStep failed: ${step.name} (exit ${r.status}).`);
    if (r.status === 2 && step.file === 'deployHub.ts') {
      console.error('This is the funding gate: fund the deployer and re-run.');
    }
    process.exit(r.status ?? 1);
  }
}
console.log('\nDemo run complete.');
