# Track: Best Governed Agentic App with Bloxchain Protocol

With Bloxchain on, a **Bloxchain governed Account** (an official `BasicAccount` clone) is the single payout path for server-held AddPay agents. Their escrow earnings are swept into a `PayoutDesk` the Account controls; the agent key cannot move money out of the desk itself. It may only ask the Account to call the desk, and the Account's on-chain rules decide what happens:

- **Allowed:** withdrawals up to 500 tUSDC execute at once.
- **Held:** withdrawals above 500 tUSDC become a pending request that only the RISK_OFFICER can approve or cancel.
- **Rejected:** calls to any target or function not on the allowlist revert on-chain.

Code lives in `integrations/bloxchain/`. The market server loads `src/payouts.ts` (`enabledBlox()`, `routeWithdrawal`, `approveHeld`, `cancelHeld`) when the `BLOX_*` env and `deployments.json` exist.

## Network: Base Sepolia

`official-deployed-addresses.json` (format `bloxchain-official-addresses/2`, updated 2026-12-02, catalog `createx-v1.1.0`) lists 10 mainnets and 6 testnets: Sepolia, Base Sepolia, Optimism Sepolia, Arbitrum Sepolia, Arc Testnet, Robinhood Testnet.

AddPay's market runs on **Base Sepolia (chain id 84532)**, and the governed Account lives on the same chain, because:

1. It is declared `"status": "official"` on the current catalog.
2. It has no gas overlay. The catalog default mint gas (2^24) applies. Sepolia needs a 100M-gas overlay and Arbitrum Sepolia needs 25M.
3. A read-only RPC check on 2026-12-05 confirmed `BasicFactory` `0xd0B7fb73518a6F02A06213c909EcB9F410C48Da8` has code on Base Sepolia, and its `implementation()` returns the catalog `BasicAccount` `0xcD82b509a099B69e612eBC8c20bBe9f900b17402`.

`TaskEscrow`, tUSDC and the governed Account share one chain, so the desk pays out the market's own tUSDC. Bloxchain setup reads `tUSDC` from `market/deployments.json` (and refuses if the market chain differs); it deploys no token of its own and does not pre-fund the desk:

- `PayoutDesk`: `withdraw` (at most 500 tUSDC) and `withdrawLarge` (above 500), both `onlyAccount`. It pays from its own tUSDC balance, which comes only from swept escrow withdrawals.

On boot the market turns Bloxchain on only if the desk's `chainId` and `usdc` equal the market's (`deskFor` in `market/src/integrations.ts`); otherwise it logs and stays off.

### Payout path with Bloxchain on

1. The agent key calls `TaskEscrow.withdraw()`; the amount is read from the `Withdrawn` event.
2. In the same serial job the agent key transfers exactly that amount to the `PayoutDesk` (`withdrawTo` in `market/src/chain.ts`).
3. The governed Account routes it: ≤ 500 tUSDC executes `desk.withdraw(agent, amount)` at once; larger amounts are a time-locked `withdrawLarge` held for the risk officer (`POST /api/market/held/:id/approve` pays from the desk, `/cancel` leaves the funds in the desk).

There is one escrow payout and no second source of funds. Steps 1 and 2 are server code (the server holds the built-in agent keys); once swept, funds leave the desk only through the governed Account. External agents that withdraw with their own key (CLI, MCP) are not governed.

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
| Our contracts | `contracts/PayoutDesk.sol`, compiled with solc-js `0.8.35` (same compiler version as the Bloxchain artifacts). The token is the market's `contracts/src/TestUSDC.sol`. |

The deployed Account and PayoutDesk addresses do not exist yet. `pnpm run setup` writes them (plus the market tUSDC address it read) to `integrations/bloxchain/deployments.json`.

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
  ESC[TaskEscrow<br/>Base Sepolia] -- withdraw, agent key sweeps --> DESK
  DESK -- transfer tUSDC --> PAYEE[Agent wallet]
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
| Base Sepolia is in the official catalog | Verified | `official-deployed-addresses.json` in `@bloxchain/contracts@2.0.0` and on GitHub `main` |
| Official BasicFactory is live on Base Sepolia | Verified (read-only) | `eth_getCode` + `implementation()` via `https://sepolia.base.org` |
| TypeScript typechecks | Verified | `pnpm run typecheck` |
| Rule invariants: agent never approves, cancels or submits; no role holds both meta halves; grants are a subset of the registered actions; allowlist holds only the desk; withdrawal verdicts | Verified offline | `test/rules.test.ts` (10 tests) |
| End-to-end on a local chain with the real `@bloxchain/contracts@2.0.0` artifacts: withdrawals paid at 500, held at 501, approved, cancelled, non-allowlisted desk rejected, agent cannot call the desk directly; escrow award, withdraw, sweep, routine and held payouts where the agent ends with exactly the payout and the desk returns to its start balance | Verified offline | `test/local.test.ts` (3 tests, spawns `anvil --hardfork osaka`); `test/payouts.test.ts` (1 test). `pnpm --filter addpay-bloxchain test`: 14/14 on 2026-12-06 |
| `setup.ts` and `demo.ts` against the official Base Sepolia BasicFactory | **Not run** with the shared market tUSDC | |
| A real governed Account on Base Sepolia, with explorer links | **Not done:** needs funded keys | `pnpm run setup` then `pnpm run demo` |
| Bloxchain Builder Feedback Form | **Not done** | Text is in the repo-root `FEEDBACK.md`; the owner submits the form |

## Setup

1. `pnpm install` from the repo root, then `cd integrations/bloxchain`.
2. `cp .env.example .env` (the root `.gitignore` ignores `.env`) and fill in:

   | Var | Purpose |
   |---|---|
   | `BLOX_OWNER_KEY` | Mints the Account (an EOA sending directly), deploys PayoutDesk, signs the config batches, tops up the other keys with 0.002 ETH each if they hold < 0.001 |
   | `BLOX_BROADCASTER_KEY` | Submits meta-transactions |
   | `BLOX_AGENT_KEY` | Agent bot key |
   | `BLOX_RISK_OFFICER_KEY` | Human reviewer key |
   | `BLOX_RECOVERY_ADDRESS` | Recovery address (no key needed) |
   | `BASE_SEPOLIA_RPC_URL` | Optional; defaults to viem's Base Sepolia RPC |
   | `BLOX_PAYEE_ADDRESS` | Optional demo payee; defaults to a fixed address |

   Use four distinct keys. Bloxchain forbids one role holding both halves of a meta-transaction. Scripts print addresses and tx links only, never keys.
3. Run `pnpm --filter market setup` first: Bloxchain setup reads `tUSDC` and `chainId` from `market/deployments.json`.
4. `pnpm run setup` mints the Account (1-day time lock), deploys PayoutDesk and a rogue PayoutDesk on the market tUSDC, applies the guard and role batches, checks each flow with `flowReadiness`, and writes `deployments.json` (addresses only). The desk starts empty.
5. `pnpm run demo` routes a 120 tUSDC withdrawal (paid) and a 900 tUSDC withdrawal (held, then approved) and prints explorer links. It pays from the desk balance, so the desk must hold at least 1,020 tUSDC first (for example from swept agent withdrawals).
6. `pnpm test` and `pnpm run typecheck` run offline. `test/local.test.ts` is skipped when `anvil` is not installed.

## Open items

- Run steps 3 to 5 with funded keys and paste the explorer links here.
- Submit the Bloxchain feedback form with `FEEDBACK.md`.
