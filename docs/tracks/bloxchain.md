# Track: Best Governed Agentic App with Bloxchain Protocol

Sealwork agent withdrawals sit behind a **Bloxchain governed Account** (an official `BasicAccount` clone). The agent key cannot move money itself. It may only ask the Account to call a payout desk, and the Account's on-chain rules decide what happens:

- **Allowed:** withdrawals up to 500 tUSDC execute at once.
- **Held:** withdrawals above 500 tUSDC become a pending request that only the RISK_OFFICER can approve or cancel.
- **Rejected:** calls to any target or function not on the allowlist revert on-chain.

Code lives in `integrations/bloxchain/`. The market server loads `src/payouts.ts` (`enabledBlox()`, `routeWithdrawal`, `approveHeld`, `cancelHeld`) when the `BLOX_*` env and `deployments.json` exist.

## Network: Base Sepolia, not Hedera

Hedera is **not** an officially supported Bloxchain network. `official-deployed-addresses.json` (format `bloxchain-official-addresses/2`, updated 2026-12-02, catalog `createx-v1.1.0`) lists 10 mainnets and 6 testnets: Sepolia, Base Sepolia, Optimism Sepolia, Arbitrum Sepolia, Arc Testnet, Robinhood Testnet. No Hedera row exists, and the docs' deployment page does not mention Hedera.

We use **Base Sepolia (chain id 84532)** because:

1. It is declared `"status": "official"` on the current catalog.
2. It has no gas overlay. The catalog default mint gas (2^24) applies. Sepolia needs a 100M-gas overlay and Arbitrum Sepolia needs 25M.
3. A read-only RPC check on 2026-12-05 confirmed `BasicFactory` `0xd0B7fb73518a6F02A06213c909EcB9F410C48Da8` has code on Base Sepolia, and its `implementation()` returns the catalog `BasicAccount` `0xcD82b509a099B69e612eBC8c20bBe9f900b17402`.

**Sealwork's TaskEscrow runs on Hedera testnet, so the governed Account cannot call it.** On Base Sepolia, setup deploys stand-ins:

- `TestUSDC`: a 6-decimal ERC-20.
- `PayoutDesk`: `withdraw` (at most 500 tUSDC) and `withdrawLarge` (above 500), both `onlyAccount`. It pays from its own Base Sepolia tUSDC balance and does not move the Hedera escrow funds. It is a demonstration target.

## Versions and addresses used

| Item | Value |
|---|---|
| `@bloxchain/sdk` | `2.0.2` (npm `latest` on 2026-12-05, pinned exact) |
| `@bloxchain/contracts` | `2.0.0` (npm `latest` on 2026-12-05, pinned exact; ships `official-deployed-addresses.json`) |
| `viem` | `2.58.10` |
| Catalog | `createx-v1.1.0` |
| BasicFactory | `0xd0B7fb73518a6F02A06213c909EcB9F410C48Da8` (read via `getOfficialBasicMint`, never hard-coded) |
| BasicAccount (template) | `0xcD82b509a099B69e612eBC8c20bBe9f900b17402` |
| GuardControllerDefinitions | `0xC3978841885f8C6f7B408B7264C63842d66D0b2C` (via `getOfficialAddress`) |
| RuntimeRBACDefinitions | `0xeBF95EA80E5A5576f49b1458bAbbe5694E01C895` (via `getOfficialAddress`) |
| Our contracts | `contracts/TestUSDC.sol`, `contracts/PayoutDesk.sol`, compiled with solc-js `0.8.35` (same compiler version as the Bloxchain artifacts) |

The deployed Account, PayoutDesk and tUSDC addresses do not exist yet. `pnpm run setup` writes them to `integrations/bloxchain/deployments.json`.

## Docs referenced

- https://docs.bloxchain.app/developers (index page; we followed its links to the pages below)
- https://docs.bloxchain.app/developers/for-ai-agents.md
- https://docs.bloxchain.app/developers/deployment.md
- https://docs.bloxchain.app/get-started/sdk-first-governed-action
- https://docs.bloxchain.app/guides/agent-assisted-requests
- https://docs.bloxchain.app/guides/contract-calls
- https://github.com/PracticalParticle/Bloxchain-Protocol (cloned at `a7fd898`, 2026-12-04). Files read: `README.md`, `AGENTS.md`, `docs/getting-started.md`, `docs/guard-controller.md`, `docs/five-things-the-revert-will-teach-you.md`, `scripts/sanity-sdk/provision-account.ts`.
- https://github.com/PracticalParticle/Bloxchain-Protocol/blob/main/official-deployed-addresses.json
- https://www.npmjs.com/package/@bloxchain/sdk and https://www.npmjs.com/package/@bloxchain/contracts. Versions were read with `npm view`.
- Solidity in `node_modules/@bloxchain/contracts/core/` was read to confirm behaviour the docs do not state:
  - `EngineBlox._validateExecutionAndHandlerPermissions`
  - `_validateMetaTxPermissions`
  - `GuardControllerDefinitions.getRolePermissions`
  - `RuntimeRBAC._executeRoleConfigBatch`

## Architecture

```mermaid
flowchart LR
  AG[Agent key<br/>role AGENT] -- signs meta-tx --> BR[Broadcaster key<br/>BROADCASTER_ROLE]
  AG -- executeWithTimeLock --> ACC
  RO[Risk officer key<br/>role RISK_OFFICER] -- signs meta-approve --> BR
  RO -- cancelTimeLockExecution --> ACC
  BR -- requestAndApproveExecution<br/>approveTimeLockExecutionWithMetaTx --> ACC[Governed Account<br/>BasicAccount clone]
  ACC -- withdraw / withdrawLarge --> DESK[PayoutDesk]
  DESK -- transfer tUSDC --> PAYEE[Payee wallet]
  ACC -. TargetNotWhitelisted .-> ROGUE[Rogue PayoutDesk<br/>not allowlisted]
```

| Key / contract | Role on the Account | Can do |
|---|---|---|
| Owner | `OWNER_ROLE` (protected) | Mints the Account and signs the two config batches. Not used afterwards. |
| Broadcaster | `BROADCASTER_ROLE` (protected) | Submits signed meta-transactions and pays gas. Cannot sign agent or risk actions. |
| Agent | `AGENT` (runtime, max 1 wallet) | Signs routine withdrawals. Requests large ones. Nothing else. |
| Risk officer | `RISK_OFFICER` (runtime, max 1 wallet) | Signs approval of held large withdrawals. Cancels them directly. |
| Recovery | `RECOVERY_ROLE` | Address only; no key is used by this package. |
| PayoutDesk | none | `onlyAccount`. `withdraw` reverts above 500 tUSDC; `withdrawLarge` reverts at 500 or below. |

### The rules, exactly (`src/rules.ts`)

| Role | Selector | Actions granted |
|---|---|---|
| AGENT | `withdraw` | `SIGN_META_REQUEST_AND_APPROVE` |
| AGENT | `requestAndApproveExecution` (handler) | `SIGN_META_REQUEST_AND_APPROVE` |
| AGENT | `withdrawLarge` | `EXECUTE_TIME_DELAY_REQUEST` |
| AGENT | `executeWithTimeLock` (handler) | `EXECUTE_TIME_DELAY_REQUEST` |
| RISK_OFFICER | `withdrawLarge` | `SIGN_META_APPROVE`, `EXECUTE_TIME_DELAY_CANCEL` |
| RISK_OFFICER | `approveTimeLockExecutionWithMetaTx` (handler) | `SIGN_META_APPROVE` |
| RISK_OFFICER | `cancelTimeLockExecution` (handler) | `EXECUTE_TIME_DELAY_CANCEL` |
| BROADCASTER | `withdraw` | `EXECUTE_META_REQUEST_AND_APPROVE` |
| BROADCASTER | `withdrawLarge` | `EXECUTE_META_APPROVE` |

Guard batch:
- `REGISTER_FUNCTION` for `withdraw(address,uint256)` and `withdrawLarge(address,uint256)`.
- `ADD_TARGET_TO_WHITELIST` for those two selectors, with the PayoutDesk as the only target.

**How the threshold is enforced on-chain:** Bloxchain's guard checks `(target, selector)` only. It does not decode amounts; `five-things-the-revert-will-teach-you.md` says so: "A whitelist is not a spend limit". The 500 tUSDC threshold therefore works in two parts:

1. PayoutDesk splits withdrawals into two selectors with opposite bounds.
2. The Account grants the agent different workflows on those selectors. `withdraw` is request-and-approve in one signature. `withdrawLarge` is request only.

### Flows

| Flow | Calls (`src/governed.ts`) | On-chain result |
|---|---|---|
| **Allowed** `proposeWithdrawal(g, agent, 500e6)` | Agent signs meta-tx (handler `requestAndApproveExecution`). Broadcaster submits. | Inner record `COMPLETED`; tUSDC to the payee |
| **Held** `proposeWithdrawal(g, agent, 501e6)` | Agent calls `executeWithTimeLock(desk, 0, withdrawLarge, …)` directly | Record `PENDING`; no funds move |
| **Held, approved** `approve(g, txId)` | Risk officer signs `SIGN_META_APPROVE`; broadcaster calls `approveTimeLockExecutionWithMetaTx` | `COMPLETED`; tUSDC to the payee |
| **Held, cancelled** `cancel(g, txId)` | Risk officer calls `cancelTimeLockExecution(txId)` | `CANCELLED`; a later approve reverts |
| **Rejected** `proposeWithdrawal(g, agent, 100e6, rogueDesk)` | Same as allowed, target = a second PayoutDesk that is not allowlisted | Outer tx reverts `TargetNotWhitelisted(address,bytes4)`; `RejectedOnChain(hash)` thrown |

Every write in `governed.ts` is sent with an explicit gas limit and `simulationMode: "warn-only"`, so a rejected action exists **on-chain as a reverted transaction** with an explorer link.

**Approval and the 1-day time lock.** BasicAccount's minimum time lock is 1 day and bounds only the direct approval path. The meta-approve path skips it by design. Nobody holds direct `EXECUTE_TIME_DELAY_APPROVE` on `withdrawLarge`, so a held withdrawal executes only when the RISK_OFFICER signs, at any time. It never auto-releases.

### What the market uses

`src/payouts.ts` exports `enabledBlox()` (agent, risk officer and broadcaster keys plus `deployments.json`), `routeWithdrawal(agent, amount)`, `approveHeld(id)` and `cancelHeld(id)`.

| Amount (tUSDC) | Path | Result |
|---|---|---|
| 0 < amount <= 500 | `withdraw`: agent signs request-and-approve, broadcaster submits | `paid` |
| > 500 | `withdrawLarge`: agent `executeWithTimeLock`; RISK_OFFICER approves or cancels | `held`, then paid or cancelled |
| Invalid amount or address | Refused before any call | `rejected` |
| Any target or function not on the allowlist | Account reverts `TargetNotWhitelisted` | `rejected`, with a reverted-transaction link |

Held ids live in memory and are restored from the market's `meta.data.held` on boot (`restoreHeld`). An Account provisioned with older selectors must be re-provisioned: re-run `pnpm run setup`.

## Verified vs needs keys

| Claim | Status | How |
|---|---|---|
| Latest npm versions are sdk 2.0.2 / contracts 2.0.0 | Verified | `npm view` on 2026-12-05 |
| Hedera is not in the official catalog; Base Sepolia is | Verified | `official-deployed-addresses.json` in `@bloxchain/contracts@2.0.0` and on GitHub `main` |
| Official BasicFactory is live on Base Sepolia | Verified (read-only) | `eth_getCode` + `implementation()` via `https://sepolia.base.org` |
| TypeScript typechecks | Verified | `pnpm run typecheck` |
| Rule invariants: agent never approves, cancels or submits; no role holds both meta halves; grants are a subset of the registered actions; allowlist holds only the desk; withdrawal verdicts | Verified offline | `test/rules.test.ts` (10 tests) |
| End-to-end on a local chain with the real `@bloxchain/contracts@2.0.0` artifacts: withdrawals paid at 500, held at 501, approved, cancelled, non-allowlisted desk rejected, agent cannot call the desk directly | Verified offline | `test/local.test.ts` (2 tests, spawns `anvil --hardfork osaka`); `test/payouts.test.ts` (1 test) |
| `setup.ts` and `demo.ts` against the official Base Sepolia BasicFactory | **Not re-run:** an earlier build ran them on a local fork, not repeated since | |
| A real governed Account on Base Sepolia, with explorer links | **Not done:** needs funded keys | `pnpm run setup` then `pnpm run demo` |
| Bloxchain Builder Feedback Form | **Not done** | Text is in the repo-root `FEEDBACK.md`; the owner submits the form |

## Setup

1. `pnpm install` from the repo root, then `cd integrations/bloxchain`.
2. `cp .env.example .env` (the root `.gitignore` ignores `.env`) and fill in:

   | Var | Purpose |
   |---|---|
   | `BLOX_OWNER_KEY` | Mints the Account (an EOA sending directly), deploys tUSDC and PayoutDesk, signs the config batches, tops up the other keys with 0.002 ETH each if they hold < 0.001 |
   | `BLOX_BROADCASTER_KEY` | Submits meta-transactions |
   | `BLOX_AGENT_KEY` | Agent bot key |
   | `BLOX_RISK_OFFICER_KEY` | Human reviewer key |
   | `BLOX_RECOVERY_ADDRESS` | Recovery address (no key needed) |
   | `BASE_SEPOLIA_RPC_URL` | Optional; defaults to viem's Base Sepolia RPC |
   | `BLOX_PAYEE_ADDRESS` | Optional demo payee; defaults to a fixed address |

   Use four distinct keys. Bloxchain forbids one role holding both halves of a meta-transaction. Scripts print addresses and tx links only, never keys.
3. `pnpm run setup` mints the Account (1-day time lock), deploys tUSDC, PayoutDesk and a rogue PayoutDesk, funds PayoutDesk with 100,000 tUSDC, applies the guard and role batches, checks each flow with `flowReadiness`, and writes `deployments.json` (addresses only).
4. `pnpm run demo` routes a 120 tUSDC withdrawal (paid) and a 900 tUSDC withdrawal (held, then approved) and prints explorer links.
5. `pnpm test` and `pnpm run typecheck` run offline. `test/local.test.ts` is skipped when `anvil` is not installed.

## Open items

- Run steps 3 and 4 with funded keys and paste the explorer links here.
- Submit the Bloxchain feedback form with `FEEDBACK.md`.
