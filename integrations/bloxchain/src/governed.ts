import {
  GUARD_CONTROLLER_FUNCTION_SELECTORS as GC,
  GuardController,
  MetaTransactionSigner,
  TxAction,
  assertInnerSuccess,
  metaTxDeadlineFor,
  txIdFromReceipt,
  type TransactionResult,
} from "@bloxchain/sdk";
import { encodeFunctionData, parseAbi, type Address, type Chain, type Hex, type PublicClient, type WalletClient } from "viem";
import { WITHDRAW_LIMIT, operationType, selector, type Fn } from "./rules.ts";

export type Governed = {
  client: PublicClient;
  chain: Chain;
  account: Address;
  desk: Address;
  agent: WalletClient;
  riskOfficer: WalletClient;
  broadcaster: WalletClient;
};

export type Outcome = { status: "executed" | "held" | "cancelled"; hash: Hex; txId: bigint };

export class RejectedOnChain extends Error {
  constructor(readonly hash: Hex) {
    super(`rejected on-chain: ${hash}`);
  }
}

const deskAbi = parseAbi([
  "function withdraw(address agent, uint256 amount)",
  "function withdrawLarge(address agent, uint256 amount)",
]);

const EXEC_GAS = 300_000n;
const SUBMIT_GAS = 1_500_000n;
const META_TTL_SEC = 3600n;

const addr = (w: WalletClient) => w.account!.address;
const gc = (g: Governed, w: WalletClient) => new GuardController(g.client, w, g.account, g.chain);
const params = (fn: Fn, args: readonly unknown[]) =>
  `0x${encodeFunctionData({ abi: deskAbi, functionName: fn, args } as never).slice(10)}` as Hex;

async function settle(g: Governed, sent: TransactionResult, status: Outcome["status"]): Promise<Outcome> {
  const receipt = await sent.wait();
  if (receipt.status !== "success") throw new RejectedOnChain(sent.hash);
  const outcomes = assertInnerSuccess(receipt, { address: g.account });
  const txId =
    status === "held"
      ? txIdFromReceipt(receipt, { address: g.account })
      : outcomes.find((o) => o.statusName === (status === "executed" ? "COMPLETED" : "CANCELLED"))?.txId;
  if (txId === undefined) throw new Error(`${sent.hash}: no ${status} record`);
  return { status, hash: sent.hash, txId };
}

async function routine(g: Governed, target: Address, fn: Fn, args: readonly unknown[]): Promise<Outcome> {
  const agent = addr(g.agent);
  const metaParams = await gc(g, g.agent).createMetaTxParams(
    g.account,
    GC.REQUEST_AND_APPROVE_EXECUTION_SELECTOR,
    TxAction.SIGN_META_REQUEST_AND_APPROVE,
    await metaTxDeadlineFor(g.client, META_TTL_SEC),
    0n,
    agent,
  );
  const unsigned = await gc(g, g.agent).generateUnsignedMetaTransactionForNew(
    agent, target, 0n, EXEC_GAS, operationType(fn), selector(fn), params(fn, args), metaParams,
  );
  const signed = await new MetaTransactionSigner(g.client, g.agent, g.account, g.chain).signMetaTransactionWithWallet(unsigned);
  const sent = await gc(g, g.broadcaster).requestAndApproveExecution(signed, {
    from: addr(g.broadcaster),
    gas: SUBMIT_GAS,
    simulationMode: "warn-only",
  });
  return settle(g, sent, "executed");
}

export async function proposeWithdrawal(g: Governed, agent: Address, amount: bigint, desk = g.desk): Promise<Outcome> {
  if (amount <= WITHDRAW_LIMIT) return routine(g, desk, "withdraw", [agent, amount]);
  const sent = await gc(g, g.agent).executeWithTimeLock(
    desk, 0n, selector("withdrawLarge"), params("withdrawLarge", [agent, amount]), EXEC_GAS, operationType("withdrawLarge"),
    { from: addr(g.agent), gas: SUBMIT_GAS, simulationMode: "warn-only" },
  );
  return settle(g, sent, "held");
}

export async function approve(g: Governed, txId: bigint): Promise<Outcome> {
  const metaParams = await gc(g, g.riskOfficer).createMetaTxParams(
    g.account,
    GC.APPROVE_TIMELOCK_EXECUTION_META_SELECTOR,
    TxAction.SIGN_META_APPROVE,
    await metaTxDeadlineFor(g.client, META_TTL_SEC),
    0n,
    addr(g.riskOfficer),
  );
  const unsigned = await gc(g, g.riskOfficer).generateUnsignedMetaTransactionForExisting(txId, metaParams);
  const signed = await new MetaTransactionSigner(g.client, g.riskOfficer, g.account, g.chain).signMetaTransactionWithWallet(unsigned);
  const sent = await gc(g, g.broadcaster).approveTimeLockExecutionWithMetaTx(signed, {
    from: addr(g.broadcaster),
    gas: SUBMIT_GAS,
    simulationMode: "warn-only",
  });
  return settle(g, sent, "executed");
}

export async function cancel(g: Governed, txId: bigint): Promise<Outcome> {
  const sent = await gc(g, g.riskOfficer).cancelTimeLockExecution(txId, {
    from: addr(g.riskOfficer),
    gas: SUBMIT_GAS,
    simulationMode: "warn-only",
  });
  return settle(g, sent, "cancelled");
}
