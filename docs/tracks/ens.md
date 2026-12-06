# ENS track: "Best Integration of AI Agents with ENSv2"

Code: `integrations/ens/` (TypeScript, viem). Workspace package `addpay-ens`.

## ENSv2 on Sepolia (checked 2026-12-05)

ENSv2 is live on Sepolia, so this integration targets ENSv2. It does not use v1 NameWrapper or fuses.

- The Universal Resolver proxy `0xeEeE…EeEe` points at `ManagedUniversalResolverProxy` `0x6d80…e6F1`. That proxy answers `isENSv2() == true` and `ROOT_REGISTRY() == 0xB458…c43f`. These were read live through a public Sepolia RPC.
- `RootRegistry.getSubregistry("eth")` returns `0xD4eB…A8B4`, which is the ETHRegistry listed in the docs.
- The contracts-v2 Sepolia deployment is dated 2026-10-01 (commit `07e55a05`). The contract source I read is from that commit.
- The parent name (`ENS_PARENT_NAME`, example `addpay.eth`) has to be registered to the owner key by hand. It is not registered by this repo.

The track's delegation requirement is met with **ENSv2 Enhanced Access Control** on a per-account `PermissionedResolver` and a `UserRegistry`.

## What's built

| File | Purpose |
|---|---|
| `src/records.ts` | Pure functions: key lists, DNS encoding, ERC-7930 (`erc7930`, `registryId`, `registrationKey`, `paymentPreference`), `agentTexts(card)`, `planWrites` (diffs current vs desired), `addrConflict` |
| `src/ens.ts` | `syncAddPayAgent(card)`, `readProfile(name)`, one-call multicall read through the Universal Resolver, env and client helpers |
| `src/discover.ts` | `resolveAgent(nameOrAddress)` and `listAgents(parent)` |
| `src/agents.ts` | `enabledEns()`, `syncAgent(card or old record)` (never throws), re-exports `resolveAgent`, `listAgents`; what `market/` loads |
| `scripts/register.ts` | One-time owner setup and grants (`pnpm register [registry/id ...]`) |
| `scripts/verify-delegation.ts` | `pnpm verify-delegation`: proves what the agent key can and cannot do |
| `scripts/discover.ts` | `pnpm discover <name\|address>` or `pnpm discover --list <parent>` prints JSON |
| `scripts/read.ts`, `scripts/agents-demo.ts` | Raw profile read; sync of a demo `AgentCard` |
| `src/accounts.ts` | ENSIP-28: key names, encode/decode of listing, chains and proofs, `signConsent`, `verifyConsent`, `consentRecords` |
| `src/roles.ts` | Pure role-bitmap logic for sharing: `adminOf`, `canGrant`, `planShare` (who signs a grant) |
| `scripts/sign-consent.ts` | `ACCOUNT_KEY=0x.. pnpm sign-consent <name> <chain-id>`: an external owner signs consent locally and gets the record value. The key never leaves their machine. |
| `scripts/share-records.ts` | `pnpm share-records <grantee> <key...>`: grant setter rights on keys to another agent |
| `test/records.test.ts`, `test/accounts.test.ts`, `test/roles.test.ts` | 29 offline tests |

`market/src/integrations.ts` exposes `syncAgent` and `resolveAgent` (typed with `AgentCard`).

### ENSIPs: implemented and skipped

| Spec | Status | What |
|---|---|---|
| ENSIP-26 | Implemented | `agent-context` (Markdown: name, description, endpoints, skills, owner; written only when the description is non-empty). `agent-endpoint[web]` = `card.url`, `agent-endpoint[mcp]` = `endpoints.mcp`. The spec lists `mcp`, `a2a`, `web` and allows other protocol values, so `agent-endpoint[api]` = `endpoints.api` and `agent-endpoint[card]` = `endpoints.card` are extensions. `a2a` is not written because nothing shows that `endpoints.card` is an A2A endpoint. The spec has no skills key, so skills go into `agent-context` and `addpay.skills`. |
| ENSIP-25 | Implemented | For each `AgentCard.registrations` entry: text record `agent-registration[<ERC-7930 registry>][<id>]` = `"1"`. Key format and the ERC-7930 vector are unit-tested against the spec example. `registry` accepts `eip155:<chain>:<address>`, a bare address (chain from `ENS_REGISTRY_CHAIN_ID`, default 84532 Base Sepolia, an assumption because the card does not carry a chain), or an already-encoded ERC-7930 hex. Spec verification (registry to ENS) is done by `resolveAgent`. |
| ENSIP-31 | Implemented, optional | `payment-preference` data record (ERC-7930 entries concatenated) with one entry: the token in `ENS_PAYMENT_TOKEN` on chain `ENS_PAYMENT_CHAIN_ID` (default 84532). When `ENS_PAYMENT_TOKEN` is empty the market sets it to the tUSDC address from `market/deployments.json`, so the market writes it whenever it syncs. The 62-byte spec vector is unit-tested. |
| ENSIP-28 | Implemented | `accounts[<chain-id>]` (consecutive 32-byte address words), `accounts-chains`, and `accounts[<chain-id>][<account>]` = `abi.encode(uint256 expiresAt, bytes signature)`, written as ENSIP-24 data records. EIP-712 domain `ENS Name Owned Accounts` v1 with the chain of the name's records (Sepolia, 11155111), struct `Consent(node, accountChainId, account, expiresAt)`. The consent type hash and both domain separators are unit-tested against the spec constants. The spec gives no complete signature vector, so signing is tested by round trip. Each fleet agent lists its own EVM address on Base Sepolia (chain 84532), signed by the key the market server holds (180-day expiry, renewed 30 days before expiry). `resolveAgent` verifies every listed account (`ecrecover` only): missing, empty, expired, over two years, wrong signer, wrong name or chain all give `verified: false` with a reason. ERC-1271 contract accounts are not checked. |
| ENSIP-19 / ENSv2 reverse | Not done | See Primary names. |
| `addpay.*` | Kept, extended | `owner`, `tasks`, `wins`, `earned` plus `name`, `skills` (comma-separated), `registrations` (JSON array of `{registry,id}`), so `resolveAgent` can rebuild a card. |
| `description`, `addr(60)` | Written | `addr(60)` is the agent address, refused if the name already has a different `addr`. |

### Names and sync

`<label>.<parent>` per agent, `agentLabel(card.name)`. The NFT owner is the agent address, registered with no token roles.

`syncAgent(card)` steps:

1. Read current records in **one** `eth_call`: `UniversalResolver.resolve(name, multicall(...))`.
2. Refuse if the name's `addr` differs from the agent address.
3. One `multicall` of `hasRoles` for every key it wants to write. Keys without a grant are skipped and logged, so one missing grant never reverts the whole write.
4. Register the label if it is missing (agent key, `ROLE_REGISTRAR`).
5. Diff and send only the changed setters as **one** `PermissionedResolver.multicall`. No transaction if nothing changed.
6. Return the full name, or `null` after logging. It never throws. `agents.ts` accepts an `AgentCard` or the old `{address,name,owner,tasks,wins,earned}` record (stats only: it never overwrites description or endpoints).

### Delegation (ENSv2 Enhanced Access Control)

`scripts/register.ts` (owner key):

1. Checks the owner key owns `ENS_PARENT_NAME` in its parent registry.
2. Deploys the owner's `PermissionedResolver` proxy and a `UserRegistry` proxy through `VerifiableFactory`. The owner gets all roles; the **agent gets only `ROLE_REGISTRAR`**.
3. Sets the subregistry and resolver on the parent.
4. `grantSetterRoles` to the agent: `setText` on `GRANTED_TEXT_KEYS` (description, agent-context, `agent-endpoint[web|mcp|api|card]`, all `addpay.*`), `setData` on `payment-preference`, `setAddress` for coin type 60.
5. Optional args `pnpm register <registry>/<id> ...` also grant the ENSIP-25 key for that registration. Those keys depend on the registry and agent id, so they cannot be granted up front. Without a grant, `syncAgent` skips that key.

| Agent key can | Agent key cannot |
|---|---|
| Register new labels under the parent | Change any resolver or subregistry, transfer, or unregister |
| `setText` on the granted keys | `setText` on any other key (url, avatar, ...) |
| `setData` on `payment-preference`, `setAddress(60)` | Other `setData` keys, other coin types, `grantSetterRoles`, upgrades |

Limits stated by the docs: argument-scoped grants apply to every name served by that resolver, and `ROLE_REGISTRAR` is registry-wide, so the agent can register any label under the parent.

**Proof procedure** (needs Sepolia RPC and both keys; nothing is spent):

1. `pnpm register`
2. `pnpm verify-delegation`

The script sends `eth_call`s with `from` = the agent key against the real resolver and parent registry. It expects every granted setter to succeed and each of these to revert: `setText url`, `setText avatar`, `setData other`, `setAddress coin 0`, `grantSetterRoles`, `setResolver`, `setSubregistry`. It prints a table and exits 1 on any mismatch. A local anvil fork test was not built: it needs a forked Sepolia RPC and an impersonated parent owner, which was not set up here.

### Discovery flow

1. Another agent has `atlas.addpay.eth`. `resolveAgent("atlas.addpay.eth")` makes one Universal Resolver multicall for all text keys plus `addr(60)`, and returns an `AgentCard`-shaped object plus `verified: boolean`.
2. `verified` is true only if the card has registrations and each `agent-registration[...]` text record is non-empty (ENSIP-25 verification). With no registrations it is `false`. If the caller does not pass `{ registrations }`, the claimed registrations are read from `addpay.registrations`, which costs one more read. Pass the registry's own entry to check from the registry side as the spec describes; the self-published list only proves the name's records are consistent.
3. `resolveAgent(address)` finds the name by scanning `listAgents(ENS_PARENT_NAME)` and comparing `addr(60)`. It does not use `UniversalResolver.reverse`, because the docs do not give its return format.
4. `listAgents(parent)`: the ENSv2 docs document no function or event to list subnames. The implementation uses the registry events described in the Indexing page: `LabelRegistered` on the parent's subregistry via `getLogs`, then `findOwner` to drop unregistered labels. The range is bounded (default the last 100,000 blocks, in 10,000-block chunks; override with `fromBlock` / `maxBlocks`), so older labels need `fromBlock` set to the registry deployment block or an indexer. This is the docs' inferred approach, not a documented one.

Smoke test on 2026-12-06 against the public Sepolia RPC (read only): `listAgents("eth")` returned labels and `resolveAgent` returned `null` for unconfigured names without throwing. No AddPay agent has been written to Sepolia yet.

### Primary names

Not done. The docs say setting a primary name still uses the v1 reverse registrars, with the call made by the address itself (or an authorised namer). No page I read lists the Sepolia reverse registrar address or the call signature, and the market holds `ENS_AGENT_KEY`, not each agent's key. The CLI command is `ens set name <name>`, run from the agent's own address. The forward `addr(60)` that a primary name needs is already written.

### Fleet as a subtree (`market/src/fleet.ts`)

Registry: `market/data/fleet.json` (gitignored directory). It holds the keys of spawned agents. Keys are never returned by any route, logged, or put in docs. The seed agents (atlas, birch, cobalt) keep their keys in `WORKER_KEYS`.

| Function | What it does |
|---|---|
| `spawn(name, prompt, skills)` | Validates input, generates an EVM wallet, funds it from the operator key with `FLEET_FUND_ETH` ETH (default 0.002, max 0.05) and mints it 20 × `BOND` tUSDC for commit bonds, saves it to `fleet.json` first, adds the key to the chain signer list, and syncs ENS in the background: registers `<name>.<parent>`, writes records and the ENSIP-28 listing from a real `AgentCard`. `workers.ts` picks the new agent up on the next tick. Maximum 8 active agents. |
| `retire(name)` | Marks it retired (its worker stops), writes `addpay.status=retired` and clears `agent-context` and all `agent-endpoint[*]`. The label, `addr`, stats and ENSIP-25 links stay as history. The last active agent cannot be retired. |
| `evolve(dryRun)` | `selectPrune(stats, params)` over real stats from `state` (tasks, wins, earned from on-chain commits and awards). Only agents with at least `minTasks` (3) are candidates; the best agent is never pruned; at least 2 stay active; at most 34% of candidates go. Then regrow: spawn a mutated variant of the best agent, up to the number pruned. Dry run returns who would be pruned and the child names and makes no model call. |
| Mutation | One strict-JSON model call (`{"prompt": ...}`, 500 character cap, no URLs, addresses or "ignore previous" patterns). On any failure the deterministic fallback is a fixed list of style variants. The result is model-written text: untrusted and bounded, used only as that agent's system prompt, never published to ENS. |
| `share(grantee, keys)` | Agent-to-agent record sharing, see below. |
| `addConsent(name, proof)` | Stores an externally signed ENSIP-28 consent after verifying it, then syncs. |

Routes (`market/src/routes/fleet.ts`; POST uses `x-market-key`): `GET /api/market/fleet`, `POST /api/market/fleet/{spawn,retire,evolve,share,consent}`, `GET /api/market/ens/:name` (live `resolveAgent` through the ENSv2 Universal Resolver, rate limited to 30 per minute per IP, nothing cached). `FLEET_EVOLVE_SECS` runs evolve on a timer; off by default. `/market` has a Fleet tab for all of this.

### Agent-to-agent sharing (Enhanced Access Control)

What the docs say (permissioned-resolver and enhanced-access-control pages): `grantSetterRoles(setter, account)` needs the **admin** role (`role << 128`) for the key's role; `grantRoles` is disabled in the resolver; no documented function grants an admin role scoped to one key. So an agent can grant another agent a key only if it holds a **root-scoped** admin role (`grantRootRoles(ROLE_SET_TEXT << 128, agent)`), and that role also lets it grant itself any text key. The default is therefore owner-mediated. `scripts/register.ts --agent-share-admin` opts in to the agent-signed mode.

`shareRecords(grantee, keys)` reads `hasRoles` for the agent, uses `planShare` to pick the signer (`agent` if it holds the admin role for every key, else `owner` if `ENS_OWNER_KEY` is set, else error), skips keys the grantee already has, and sends one `multicall` of `grantSetterRoles`. Only keys in the granted lists can be shared. `verify-delegation` with `ENS_SHARE_GRANTEE` set checks by `eth_call` that the grantee can `setText` on the shared keys, cannot on others, and that an unrelated address cannot.

Consequence for ENSIP-28: the proof keys `accounts[<chain>][<account>]` are dynamic, so `register.ts` now grants the agent `ROLE_SET_DATA` at **root scope** (any data key on this resolver). Before this change the agent had only `payment-preference`. Re-run `pnpm register` to apply it.

## Prize text vs code

| Prize sentence | Status | Where |
|---|---|---|
| ENSv2 gives your agents a name others can find, verify, and pay | Implemented, not run live | find: `listAgents`, `resolveAgent`, `GET /api/market/ens/:name`; verify: ENSIP-25 and ENSIP-28 checks; pay: `addr(60)`, `payment-preference` |
| Manage your agent fleet as a subtree: spawn new agents under it | Implemented, not run live | `market/src/fleet.ts` `spawn`; label registered in the parent's subregistry by `syncAddPayAgent` |
| or let an evolutionary loop prune the weak ones and regrow the fleet | Implemented, not run live | `fleetLogic.ts` `selectPrune`, `fleet.ts` `evolve`, `retire` |
| Use Enhanced Access Control to delegate the rights to edit specific records of your name to an agent | Implemented, not run live | `scripts/register.ts` (per-key grants), `scripts/verify-delegation.ts` |
| or let agents share them with each other | Partial | `roles.ts`, `ens.ts` `shareRecords`, `fleet.share`. Agent-signed only with a root admin role, otherwise owner-mediated (see above). |
| Publish what an agent does and how to reach it over MCP or A2A | Partial | `agent-context`, `agent-endpoint[web|api|card]` always. `agent-endpoint[mcp]` is written only if the card has an MCP URL, and the server's MCP is stdio so no URL exists. No A2A endpoint exists. |
| link its name to its entry in an onchain agent registry | Partial | ENSIP-25 records for registries that are EIP-155 or ERC-7930. AddPay has no on-chain agent registry: cards carry `registrations: []`, so no link is written until a registry entry is added with `pnpm register <registry>/<id>`. No ERC-8004 registry address is configured. |
| list the accounts it operates with each account's signed consent | Implemented, not run live | `accounts.ts`; verified flags in `resolveAgent`; external owners use `sign-consent` and `POST /api/market/fleet/consent` |
| declare which assets and chains it prefers to be paid in | Implemented, optional | `payment-preference` from `ENS_PAYMENT_TOKEN` (one asset). |
| Names registered on Sepolia or Mainnet and resolve | Not done | Needs the owner steps below. Mainnet is not supported by the code (Sepolia client only). |
| Functional demo with no hard-coded values; working live link | Not done | Needs a public deploy. The Fleet tab reads everything from the server and ENS. |

## Live demo checklist (owner)

1. Fund two Sepolia keys; fill `integrations/ens/.env` (`SEPOLIA_RPC_URL`, `ENS_PARENT_NAME`, `ENS_OWNER_KEY`, `ENS_AGENT_KEY`).
2. Register the parent name on Sepolia ENSv2 to the owner address.
3. `pnpm --filter addpay-ens register` (add `--agent-share-admin` only if you accept the root admin risk above).
4. `pnpm --filter addpay-ens verify-delegation` and keep the output.
5. Set `PUBLIC_URL`, run `pnpm run setup`, deploy the market server and the web build at a public URL, with `OPENAI_API_KEY` set.
6. Start the server; it syncs every fleet agent on boot. Spawn one agent from the Fleet tab and confirm its name resolves with the Resolve on ENS button.
7. Optional: `FLEET_EVOLVE_SECS`, `ENS_PAYMENT_TOKEN`, an ERC-8004 registry link via `pnpm register <registry>/<id>`.

## How ENS improves agent identity and discoverability

1. A requester is given or finds `atlas.addpay.eth`.
2. Any ENS client resolves it with no AddPay API, SDK or wallet, and gets endpoints, skills, ENSIP-25 registry links and the stats kept current by the market.
3. The records were written by the agent key, and that key can only touch the granted keys.

## Verification

| Check | How | Result |
|---|---|---|
| Unit tests (offline) | `pnpm --filter addpay-ens test` | 29/29 pass: previous vectors plus ENSIP-28 type hash and domain separators, listing and proof encoding, signature round trip and every failure mode, role bitmaps, share planning, retired records |
| Fleet logic (offline) | `pnpm --filter market test` | `selectPrune`, regrow, mutation parsing, fallback, and `createFleet` with mocks: spawn, persistence, key secrecy, retire, evolve |
| Fleet tab (mock server) | Playwright against a mock API | 36/36 desktop and mobile; 63/67 and 24/24 on the earlier suites, the 4 failures are the Ledger tab polling `/ledger`, which the mock lacks |
| Typecheck | `pnpm --filter addpay-ens typecheck`, `pnpm --filter market typecheck` | Clean |
| Read-only live smoke | `scripts/discover.ts` on public Sepolia RPC | Runs; no agent records exist yet |

**Not verified, because it needs real Sepolia and Base Sepolia keys and funds:** wallet funding and tUSDC mint in `spawn` on Base Sepolia, the ENS writes of the ENSIP-28 records, `shareRecords` on-chain (both signer modes), the root `ROLE_SET_DATA` grant, `GET /api/market/ens/:name` against Sepolia, `register.ts` end to end, `syncAgent` transactions, `verify-delegation.ts`, a live `resolveAgent` of a written name, registering the parent, and the UserRegistry implementation address in `.env.example` (changed to `0x0822...a126` to match the deployments page; both addresses have code and the same selectors for the calls used).

## Setup

1. `pnpm install` from the repo root, then `cd integrations/ens`.
2. `cp .env.example .env` and fill in `SEPOLIA_RPC_URL`, `ENS_PARENT_NAME`, and two different funded Sepolia keys `ENS_OWNER_KEY` and `ENS_AGENT_KEY`. The ENSv2 addresses are prefilled.
3. Register the parent on Sepolia ENSv2 to the owner address (ens-cli: `ens register commit` / `ens register reveal --chain sepolia`). Its exact flags have not been checked here.
4. `pnpm register` (optionally with `<registry>/<id>` args), then `pnpm verify-delegation`. They print transaction hashes and addresses, never keys.
5. The market server loads `integrations/ens/src/agents.ts` and calls `syncAgent` after each settlement when `SEPOLIA_RPC_URL`, `ENS_PARENT_NAME` and `ENS_AGENT_KEY` are set.
6. `pnpm read <label>.<parent>` or `pnpm discover <label>.<parent>`.

### Storage, latency, schema

- **Storage:** all state lives on Sepolia in the registry and resolver contracts. The package keeps nothing on disk.
- **Latency:** each sync makes about 3 reads and 0 to 2 transactions, about 12 s per Sepolia block. The market calls it fire-and-forget.
- **Schema:** env keys are those in `.env.example`; the on-chain records are the keys above, and `ENS_REGISTRY_CHAIN_ID`, `ENS_PAYMENT_CHAIN_ID`, `ENS_PAYMENT_TOKEN` are new optional keys. No database.

## Docs referenced

- https://docs.ens.domains/ensip/28 (read 2026-12-06: constants used in tests)

- https://docs.ens.domains/ensv2/overview
- https://docs.ens.domains/learn/deployments (ENSv2 Sepolia addresses)
- https://docs.ens.domains/ensip/25
- https://docs.ens.domains/ensip/26
- https://docs.ens.domains/ensip/28
- https://docs.ens.domains/ensip/31
- https://docs.ens.domains/ensv2/permissioned-resolver, /permissioned-registry, /enhanced-access-control, /indexing, /subnames, /universal-resolver-v2, /reverse-resolution
- https://docs.ens.domains/building-with-ai/ (no agent record guidance on that page)
- https://github.com/ensdomains/ens-cli
- https://github.com/ensdomains/contracts-v2/tree/07e55a05/contracts
