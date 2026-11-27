# WristKey scoped-delegation agent infrastructure — Celo leg

Agent-economy infrastructure on Celo (chain 42220) for the Prezenti
Frontier pool. A port of the WGS scoped-delegation design from the wallet
app (ERC-7710 leash: caps, allowlists, expiry, revocation; signing
on-device / by the owner key; WGS never takes custody of funds or keys)
to Celo mainnet, framed as infrastructure other builders and agents can
transact through — the delegation/relay layer, not the wallet app.

Ethereum/Base remains the WGS foundation in all external wording. Celo is
a grant-funded leg (same pattern as the Stellar leg). ForumPay is never
named externally.

## What it is

- **`src/WristKeyAgentHub.sol`** — discovery + audit registry for scoped
  agent payments on Celo. It never holds funds or keys. It records
  delegation grants and payment receipts so other builders/agents can
  discover delegation-enabled accounts and verify an agent's activity.
  Registration is proof-based: a record can only be created after the
  leash has actually been redeemed (the hub reads the DelegationManager's
  caveat enforcers — spent amount / call count for the delegation hash).
  Receipts are agent attestations; settlement proof is the native-token
  transfer itself on CeloScan.
- **`service/`** — TypeScript agent service (viem + MetaMask Smart
  Accounts Kit) that deploys the hub, creates the demo DeleGator smart
  account, signs the ERC-7710 leash, executes scoped CELO payments via
  `DelegationManager.redeemDelegations`, and registers the agent on
  ERC-8004. No bundler or paymaster is needed: the agent EOA calls the
  DelegationManager directly, and the delegator account is deployed by a
  plain owner transaction to the SimpleFactory.

## Verified on Celo mainnet, 2026-11-27 (read-only)

- MetaMask DelegationManager `0xdb9B1e94B5b69Df7e401DDbedE43491141047dB3`
  — code present; kit v1.6.0 and v2.0.0 both return a Celo (42220)
  environment.
- EntryPoint v0.7, SimpleFactory, HybridDeleGator implementation — code
  present.
- ERC-8004 Identity Registry `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432`
  — code present, `name()` returns `AgentIdentity`; ~10,160 agents
  registered (QuickNode explorer).
- Self Agent Registry `0xaC3DF9ABf80d0F5c020C06B04Cced27763355944` —
  code present, `name()` returns `Self Agent ID`.
- cUSD `0x765DE816845861e75A25fCA122bb6898B8B1282a` — symbol `cUSD`,
  18 decimals. (Demo payments use native CELO so no stablecoin funding
  is needed; cUSD payments are the documented follow-up.)
- Live gas price ~200 gwei. Public RPCs that answer: Ankr
  (`https://rpc.ankr.com/celo`), dRPC (`https://celo.drpc.org`).
  Forno timed out on 2026-11-27.

## Fork dry run (full flow, 2026-11-27)

Run end-to-end against an Anvil fork of Celo mainnet (`anvil
--fork-url https://rpc.ankr.com/celo --chain-id 42220`). Everything
below is fork evidence — the transactions exist only in the fork, not
on mainnet. Real mainnet hashes come after funding (see below).

- Hub deployed: `0xb41e93fb59da05149f2cc452ac9c5f9e6d59946d`
  (766,641 gas). Plain CREATE deployment, so the mainnet address will
  differ (it depends on the deployer nonce at deploy time); the fork
  address is illustrative only.
- DeleGator account deployed: `0x85D11ff57cb0b7742ee8762F082357EEC2B39Cd9`
  (186,725 gas; deterministic from owner + salt, so the same on mainnet).
- Leash: 0.05 CELO cap / 24h / 10 calls, allowlist = recipient only.
  Delegation hash `0x3fc2d537473c19c2e5e61105d359f0046d93dfc6707c2f5b2feb5fae3f6f8a2e`.
- 3 × 0.01 CELO scoped payments redeemed + attested (spent 0.03/0.05,
  calls 3/10). One redemption: 240,334 gas.
- ERC-8004 registration succeeded on the fork (agent id 10161 in fork
  state — the real mainnet id is assigned at real registration).
- `forge test`: 14/14 pass. `tsc --noEmit`: clean.

Two design findings from the fork run (both fixed in this tree):

1. A redemption under a native-transfer leash can only contain native
   transfers. The first version batched hub calls into the redemption
   and reverted with `CaveatEnforcer:invalid-call-type`. The hub calls
   now happen as separate agent transactions (redeem → register →
   attest).
2. The DeleGator account's ERC-1271 `isValidSignature` returns
   `0xffffffff` for a delegation's EIP-712 digest, so the hub cannot
   verify a leash by signature. Registration instead requires the
   leash to have been redeemed at least once, proven by reading the
   enforcers (`spentMap` / `callCounts` for the delegation hash).

## Mainnet deployment — BLOCKED on funding (Gabriel's step)

The deployer key is fresh, generated locally 2026-11-27, stored only
in `<goal>/hidden_files/keys/deployer.key.json` (chmod 600). Only its
public address is ever reported.

- **Send 2 CELO to `0xd8DFB3CBF92c622478cDD83F8cB6763eef928AF4` on Celo
  mainnet.** Measured cost of the full run at live gas (~200 gwei) is
  ~0.5 CELO of gas + 0.1 CELO to fund the demo account (0.03 CELO of
  that returns to the deployer as the demo recipient). 2 CELO leaves
  buffer for gas spikes and repeat demo runs. Unused CELO stays in
  this wallet.
- Then run: `RPC_URL=https://rpc.ankr.com/celo npm run demo`
  (from `service/`). It deploys the hub, funds the keys, signs the
  leash, runs 3 scoped payments, registers ERC-8004, and prints the
  status with CeloScan links. The deploy script exits code 2 with
  this same funding request while the deployer is unfunded — verified
  against mainnet 2026-11-27 (balance 0 CELO).

Other keys (same treatment — fresh, local, chmod 600, never printed):

- delegator owner: `0xBa67bD07DAB71256543Da2d2Ca3Bff90aEC93026`
- agent: `0x6B28a9cF2056B0D6D51252AA9665cBCEB113199f`

## Self Protocol Agent ID — Gabriel's step (cannot be done by an agent)

The Self Agent ID (soulbound NFT on Celo) requires a real human to
scan a passport or EU ID in the Self app — a ZK proof is generated
on the phone and no personal data leaves it. Recommended mode:
`wallet-free` (the agent keeps its own key; Gabriel only does the
one-time scan). Steps: install the Self app, `npm install
@selfxyz/agent-sdk`, start a `wallet-free` mainnet registration
session for the agent address above, scan the QR in the Self app,
scan the passport/ID, wait for completion (~5–15 min). The
`AGENT_PRIVATE_KEY` export window is 30 minutes after completion —
store it as a secret, never commit it. Test first on Celo Sepolia
with a mock passport (no Gabriel step needed there).

## Prezenti Frontier — corrected facts (live site, 2026-11-27)

The Nov 21 brief's figures were wrong; the live site and forum say:

- Frontier grants are capped at **$15,000 USDm** (not $100K), paid in
  **USDm** (Mento dollar, not USDC), 20% at onset / 80% on delivery
  milestones, four months from contract to delivery.
- Season 3 total budget is $172,000 across four pools (not a 1M CELO
  Frontier pool).
- Applications close **Dec 29, 2026**, but review is rolling and
  Frontier funding may run out earlier — treat early December as the
  practical deadline.
- ERC-8004 registration is **optional for pure infrastructure**
  projects; Self Agent ID is required **or a commitment to integrate**.
- Celo mainnet deployment + verifiable onchain activity are mandatory
  and will be verified. KarmaGAP profile is required and must be kept
  up to date.

## Run it

```bash
cd service
npm install
# fork dry run:
#   anvil --fork-url https://rpc.ankr.com/celo --chain-id 42220 --port 8545
#   fund the three keys with anvil_setBalance, then:
RPC_URL=http://127.0.0.1:8545 npm run demo
# mainnet (after the 2 CELO funding above):
RPC_URL=https://rpc.ankr.com/celo npm run demo
```

Individual steps: `npm run deploy | delegate | pay | register8004 |
status`. State lives in `<goal>/hidden_files/` (`celo-leg-state.json`,
`delegation.json`, `leash.json`, `activity-log.json`, `erc8004.json`).
Keys live in `<goal>/hidden_files/keys/` and are git-ignored by
location (outside this repo). Nothing in this tree is pushed to
GitHub — local commits only, per standing rule.
