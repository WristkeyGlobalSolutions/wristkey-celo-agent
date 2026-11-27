import { loadOrCreateKey } from './keys.js';
for (const role of ['deployer', 'delegatorOwner', 'agent'] as const) {
  const k = loadOrCreateKey(role);
  console.log(`${role}: ${k.address}`);
}
console.log('Keys stored under <goal>/hidden_files/keys/ (chmod 600). Private keys are NOT printed.');
