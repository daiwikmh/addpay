# FEEDBACK

Developer feedback from building AddPay (Dec 2026). Each item is something we actually ran into.

- **Repository:** https://github.com/daiwikmh/addpay
- **This file:** https://github.com/daiwikmh/addpay/blob/main/FEEDBACK.md
- **Bloxchain Builder Feedback Form:** https://forms.gle/DKkTisEkeEeh7nay7 (submitted by the team with the two links above)

## Bloxchain Protocol — developer feedback (AddPay)

This feedback comes from building `integrations/bloxchain/`. That package mints an official BasicAccount, configures two runtime roles (AGENT, RISK_OFFICER), allowlists one custom contract, and runs allowed, held and rejected flows.

- **Packages:** `@bloxchain/sdk@2.0.2`, `@bloxchain/contracts@2.0.0`, viem 2.58.10.
- **Repo:** `PracticalParticle/Bloxchain-Protocol` at `a7fd898`.
- **How we tested:**
  - on local anvil (osaka) with the published artifacts;
  - on an anvil fork of Base Sepolia, using the official BasicFactory.
- **Live testnet:** nothing was run there yet.

### What worked well

- **The official address file ships in the npm package.** With `resolveOfficialNetwork`, `assertNetworkIsOfficial`, `getOfficialBasicMint`, `getOfficialAddress` and `basicFactorySendGasLimit`, choosing the network and the mint gas took about ten lines, and no address was hard-coded.
- **`flowReadiness` is the most useful helper in the SDK.** It checks schema, whitelist and grants in one call and names the missing row. We run it after setup as an assertion.
- **The batch encoders are pure.** `encodeRegisterFunction`, `encodeAddFunctionToRole` and the others take the client and definitions address but do not use them. We could therefore unit-test our whole rule set offline.
- **`@bloxchain/contracts` ships full artifacts:** bytecode plus `linkReferences`. We deployed the entire catalog (EngineBlox, 3 definition libraries, a linked BasicAccount, BasicFactory) to a local anvil and ran a real end-to-end test without keys or a testnet. The flow then behaved the same on a Base Sepolia fork.
- **`five-things-the-revert-will-teach-you.md` is excellent.** It explains whitelist vs permission, the self-reference rule, meta-approve vs time lock, and "a whitelist is not a spend limit". Each of these would otherwise have cost us a failed transaction.

### Friction and gaps (in the order we hit them)

1. **The handler-selector grant for runtime roles is not documented for SDK users.** A custom role that signs `requestAndApproveExecution` needs a grant on the execution selector **and** a grant on the handler selector. The same holds for `executeWithTimeLock`, `approveTimeLockExecutionWithMetaTx` and `cancelTimeLockExecution`. Here is how we found out:
   1. `getting-started.md` §3 shows only OWNER/BROADCASTER. Those roles already hold the handler grants from `GuardControllerDefinitions.getRolePermissions`.
   2. The five-things page shows a `BRANCH_MANAGER` example that grants only the execution selector.
   3. We learned the rule by reading `EngineBlox._validateExecutionAndHandlerPermissions`, which checks `hasActionPermission` on both selectors.
   4. We confirmed it by test. With the AGENT's handler grant removed, the agent's signed `requestAndApproveExecution` reverts `SignerNotAuthorized(address)` (`0x3b94fe24`). The error does not say which grant is missing.

   Suggestion: add one line to that example, and have `flowReadiness` check the handler grant for runtime roles.
2. **The docs-site guides are UI-only.** `guides/agent-assisted-requests` and `guides/contract-calls` describe Platform screens such as Policies, Gates and Signers, with no SDK code. Two problems follow:
   - The SDK names for those UI concepts are not given. "Gate" appears to map to the handler-selector grant above.
   - `contract-calls` says "No custom selector registration is needed". For an SDK integrator calling a custom contract function, `REGISTER_FUNCTION` *is* needed, and `executeWithTimeLock` then fails without it.

   A side-by-side "UI step → SDK call" table would remove a lot of guessing.
3. **`docs/guard-controller.md` contradicts the rest of the docs.**
   - It signs meta-transactions with `walletClient.signMessage({ message: { raw: metaTx.message } })`, which is EIP-191. `getting-started.md` and `for-ai-agents` say never to use EIP-191 and to use `MetaTransactionSigner.signMetaTransactionWithWallet`.
   - It imports from `'@bloxchain/sdk/typescript'`. That path is not exported in 2.0.2: `import('@bloxchain/sdk/typescript')` fails with `ERR_PACKAGE_PATH_NOT_EXPORTED`.
   - Its time-lock example calls `extractTxIdFromReceipt(receipt)`, which does not exist in the SDK. The real helper is `txIdFromReceipt`.
4. **`readInnerOutcomes` / `assertInnerSuccess` return terminal statuses only.** After `executeWithTimeLock` the record is `PENDING`, so these functions return nothing for it. We had to switch to `txIdFromReceipt` for the held path. The getting-started section on "a mined receipt is not a result" does not mention this.
5. **The `GAS_ENVELOPE` batch values fit a one-action batch only.** `GAS_ENVELOPE.guardConfigBatch` is 1,000,000. With a six-action guard batch (3 × `REGISTER_FUNCTION` + 3 × whitelist) sent at 2M gas:
   - the outer transaction reverted;
   - the inner `executeGuardConfigBatch` received ~60k gas and failed with `ReentrancySentryOOG`.

   Measured on a Base Sepolia fork: guard batch 2.91M gas used, role batch (4 role/wallet actions + 11 grants) 5.88M. A per-action gas figure in the docs, or a helper that sizes it, would help.
6. **`simulationMode: 'warn-only'` prints undecoded custom errors.** For example: `reverted with the following signature: 0x1fe7e0ac`. Also, `decodeRevert('0x1fe7e0ac', ALL_ERROR_ABI)` returns `undefined` for a selector-only payload. We had to match selectors by hand to get `TargetNotWhitelisted(address,bytes4)`. Suggestion: decode errors by selector when the args are missing.
7. **There is no amount-aware policy.** The guard checks `(target, selector)` only. The docs are honest about this. To express "withdrawals above 500 need review", we had to change the *target* contract into two selectors with opposite bounds (`withdraw` ≤ limit, `withdrawLarge` > limit). Integrators who cannot change the target cannot build this rule. A per-selector numeric argument cap would cover the most common agent policy.
8. **Time lock and meta-approve interact in a way the docs flag but give no pattern for.**
   - BasicAccount's minimum time lock is 1 day, so a hackathon demo cannot use the direct `approveTimeLockExecution` path.
   - The meta-approve path ignores `releaseTime`.
   - Our "hold for review" therefore means "pending until the reviewer signs", not "pending for at least N hours".

   A documented recipe would help, for example a review-only role that has no direct approve.
9. **Viem typing.** SDK classes take an unparameterised `PublicClient`. A client created with `chain: baseSepolia`, an OP-stack chain with the `deposit` transaction type, does not type-check against it, so we had to add `as PublicClient`.
10. **Version and commit drift in the docs:**
    - `AGENTS.md` says Solidity `0.8.34`, while the contracts and the 2.0.0 artifact manifest use `0.8.35`.
    - The docs-site deployment page pins clone commit `99beac2d…` but links the catalog file at `4cc77ad7…`.
    - `docs.bloxchain.app/developers` does not list the supported networks inline. We took them from the README and the JSON file.
11. **The key-handling advice conflicts with every runnable example.** `for-ai-agents` says to store keys in a secret store, "not in `.env` files". The repository's own scripts (`.env.deployment`, `provision-account.ts`) and the getting-started snippets all use env vars. We followed the env-var pattern because the hackathon setup requires it.
12. **Network fit.** The catalog decided our chain: we moved the market's escrow and token to Base Sepolia so the governed Account pays out the real escrow earnings on the same chain, instead of controlling a stand-in desk on a second chain. A catalog note listing what an unlisted network needs (Cancun-level opcodes, ~16.7M gas per transaction, `getting-started.md` §6) would help teams check a chain before building on it.

### Bugs found

- Docs: the bad import path `@bloxchain/sdk/typescript`, the EIP-191 signing example, and the non-existent `extractTxIdFromReceipt` (item 3).
- Docs: by our reading of `EngineBlox`, the `BRANCH_MANAGER` example is incomplete without handler grants (item 1). We tested the same pattern on our AGENT role, not the example verbatim.
- We found **no contract or SDK runtime bugs**. Every revert we hit was a configuration error on our side and matched the documented rules once we read the Solidity.
