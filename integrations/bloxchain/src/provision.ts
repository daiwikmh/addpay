import {
  BasicFactory,
  GUARD_CONTROLLER_FUNCTION_SELECTORS as GC,
  GUARD_CONTROLLER_OPERATION_TYPES as GC_OP,
  GuardController,
  MetaTransactionSigner,
  RUNTIME_RBAC_FUNCTION_SELECTORS as RBAC,
  RUNTIME_RBAC_OPERATION_TYPES as RBAC_OP,
  RuntimeRBAC,
  TxAction,
  assertInnerSuccess,
  flowReadiness,
  formatFlowReadiness,
  guardConfigBatchExecutionParams,
  metaTxDeadlineFor,
  roleConfigBatchExecutionParams,
} from "@bloxchain/sdk";
import { erc20Abi, parseEther, type Abi, type Address, type Chain, type Hex, type PublicClient, type WalletClient } from "viem";
import { compile } from "./contracts.ts";
import { FUNCTIONS, GRANTS, TIMELOCK_SEC, USDC, guardActions, roleActions, selector, type Fn } from "./rules.ts";

export type Wallets = { owner: WalletClient; broadcaster: WalletClient; agent: WalletClient; riskOfficer: WalletClient };
export type Catalog = { factory: Address; sendGas: bigint; guardDefs: Address; rbacDefs: Address };
export type Deployment = {
  chainId: number;
  account: Address;
  usdc: Address;
  desk: Address;
  rogueDesk: Address;
  owner: Address;
  broadcaster: Address;
  agent: Address;
  riskOfficer: Address;
  recovery: Address;
  txs: Record<string, Hex>;
};

const MIN_GAS_BALANCE = parseEther("0.001");
const TOP_UP = parseEther("0.002");
const BATCH_GAS = 9_000_000n;
const BATCH_SEND_GAS = 14_000_000n;
const addr = (w: WalletClient) => w.account!.address;

export async function provision(client: PublicClient, chain: Chain, w: Wallets, recovery: Address, catalog: Catalog): Promise<Deployment> {
  const owner = addr(w.owner);
  const txs: Record<string, Hex> = {};
  const mined = async (name: string, hash: Hex) => {
    txs[name] = hash;
    const receipt = await client.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`${name} reverted: ${hash}`);
    return receipt;
  };

  for (const [name, wallet] of Object.entries({ broadcaster: w.broadcaster, agent: w.agent, riskOfficer: w.riskOfficer })) {
    if ((await client.getBalance({ address: addr(wallet) })) >= MIN_GAS_BALANCE) continue;
    await mined(`fund_${name}`, await w.owner.sendTransaction({ account: w.owner.account!, chain, to: addr(wallet), value: TOP_UP }));
  }

  const factory = new BasicFactory(client, w.owner, catalog.factory, chain, catalog.sendGas);
  const mint = await factory.cloneBlox(
    { initialOwner: owner, broadcaster: addr(w.broadcaster), recovery, timeLockPeriodSec: TIMELOCK_SEC },
    { from: owner },
  );
  const account = factory.cloneAddressFromReceipt(await mined("mint", mint.hash));
  if (!account) throw new Error("no BloxCloned event in the mint receipt");

  const artifacts = compile();
  const deploy = async (name: string, abi: Abi, bytecode: Hex, args: unknown[]) => {
    const hash = await w.owner.deployContract({ abi, bytecode, args, account: w.owner.account!, chain });
    return (await mined(name, hash)).contractAddress!;
  };
  const usdc = await deploy("usdc", artifacts.TestUSDC.abi, artifacts.TestUSDC.bytecode, [1_000_000n * USDC]);
  const desk = await deploy("desk", artifacts.PayoutDesk.abi, artifacts.PayoutDesk.bytecode, [usdc, account]);
  const rogueDesk = await deploy("rogueDesk", artifacts.PayoutDesk.abi, artifacts.PayoutDesk.bytecode, [usdc, account]);
  await mined(
    "fundDesk",
    await w.owner.writeContract({ address: usdc, abi: erc20Abi, functionName: "transfer", args: [desk, 100_000n * USDC], account: w.owner.account!, chain }),
  );

  const ownerSigned = async (handler: Hex, op: Hex, execution: Hex, executionParams: Hex, gas: bigint) => {
    const reader = new GuardController(client, w.owner, account, chain);
    const metaParams = await reader.createMetaTxParams(
      account, handler, TxAction.SIGN_META_REQUEST_AND_APPROVE, await metaTxDeadlineFor(client, 3600n), 0n, owner,
    );
    const unsigned = await reader.generateUnsignedMetaTransactionForNew(owner, account, 0n, gas, op, execution, executionParams, metaParams);
    return new MetaTransactionSigner(client, w.owner, account, chain).signMetaTransactionWithWallet(unsigned);
  };
  const submitted = { from: addr(w.broadcaster), gas: BATCH_SEND_GAS, simulationMode: "warn-only" as const };

  const guardTx = await new GuardController(client, w.broadcaster, account, chain).guardConfigBatchRequestAndApprove(
    await ownerSigned(
      GC.GUARD_CONFIG_BATCH_META_SELECTOR,
      GC_OP.CONTROLLER_CONFIG_BATCH,
      GC.GUARD_CONFIG_BATCH_EXECUTE_SELECTOR,
      guardConfigBatchExecutionParams(client, catalog.guardDefs, guardActions(client, catalog.guardDefs, desk)),
      BATCH_GAS,
    ),
    submitted,
  );
  assertInnerSuccess(await mined("guardBatch", guardTx.hash), { address: account });

  const roleTx = await new RuntimeRBAC(client, w.broadcaster, account, chain).roleConfigBatchRequestAndApprove(
    await ownerSigned(
      RBAC.ROLE_CONFIG_BATCH_META_SELECTOR,
      RBAC_OP.ROLE_CONFIG_BATCH,
      RBAC.ROLE_CONFIG_BATCH_EXECUTE_SELECTOR,
      roleConfigBatchExecutionParams(client, catalog.rbacDefs, roleActions(client, catalog.rbacDefs, addr(w.agent), addr(w.riskOfficer))),
      BATCH_GAS,
    ),
    submitted,
  );
  assertInnerSuccess(await mined("roleBatch", roleTx.hash), { address: account });

  const reader = new GuardController(client, w.owner, account, chain);
  for (const fn of Object.keys(FUNCTIONS) as Fn[]) {
    const roles = GRANTS.filter((g) => g.selector === selector(fn)).map(({ role, actions }) => ({ role, actions }));
    const readiness = await flowReadiness(reader, { selector: selector(fn), targets: [desk], roles, accountAddress: account });
    if (!readiness.open) throw new Error(formatFlowReadiness(readiness));
  }

  return {
    chainId: chain.id,
    account,
    usdc,
    desk,
    rogueDesk,
    owner,
    broadcaster: addr(w.broadcaster),
    agent: addr(w.agent),
    riskOfficer: addr(w.riskOfficer),
    recovery,
    txs,
  };
}
