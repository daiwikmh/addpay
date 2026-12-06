import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import {
  createPublicClient,
  createWalletClient,
  erc20Abi,
  http,
  parseAbi,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { RejectedOnChain, approve, cancel, proposeWithdrawal, type Governed } from "../src/governed.ts";
import { provision, type Deployment } from "../src/provision.ts";
import { USDC } from "../src/rules.ts";

const PORT = 8611;
const ANVIL_KEYS: Hex[] = [
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
];

const hasAnvil = spawnSync("anvil", ["--version"]).status === 0;
const require = createRequire(import.meta.url);
const artifact = (name: string) => JSON.parse(readFileSync(require.resolve(`@bloxchain/contracts/artifacts/${name}.json`), "utf8"));

let anvil: ChildProcess;
let client: PublicClient;
let wallets: WalletClient[];
let d: Deployment;
let g: Governed;

async function deployCatalog(owner: WalletClient) {
  const deploy = async (bytecode: Hex, abi: unknown[] = [], args: unknown[] = []) => {
    const hash = await owner.deployContract({ abi, bytecode, args, account: owner.account!, chain: foundry });
    return (await client.waitForTransactionReceipt({ hash })).contractAddress!;
  };
  const libs: Record<string, Address> = {};
  for (const name of ["EngineBlox", "SecureOwnableDefinitions", "RuntimeRBACDefinitions", "GuardControllerDefinitions"]) {
    libs[name] = await deploy(artifact(name).bytecode);
  }
  const account = artifact("BasicAccount");
  let bytecode: string = account.bytecode;
  for (const refs of Object.values(account.linkReferences) as Record<string, { start: number; length: number }[]>[]) {
    for (const [lib, spots] of Object.entries(refs)) {
      for (const { start } of spots) bytecode = bytecode.slice(0, 2 + start * 2) + libs[lib].slice(2).toLowerCase() + bytecode.slice(2 + start * 2 + 40);
    }
  }
  const implementation = await deploy(bytecode as Hex);
  const factory = artifact("BasicFactory");
  return {
    factory: await deploy(factory.bytecode, factory.abi, [implementation]),
    sendGas: 16_777_216n,
    guardDefs: libs.GuardControllerDefinitions,
    rbacDefs: libs.RuntimeRBACDefinitions,
  };
}

before(async () => {
  if (!hasAnvil) return;
  anvil = spawn("anvil", ["--port", String(PORT), "--hardfork", "osaka", "--silent"]);
  const transport = http(`http://127.0.0.1:${PORT}`);
  client = createPublicClient({ chain: foundry, transport, pollingInterval: 100 }) as PublicClient;
  for (let i = 0; i < 50; i++) {
    try {
      await client.getChainId();
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  wallets = ANVIL_KEYS.map((k) => createWalletClient({ account: privateKeyToAccount(k), chain: foundry, transport }));
  const [owner, broadcaster, agent, riskOfficer] = wallets;
  d = await provision(client, foundry, { owner, broadcaster, agent, riskOfficer }, "0x000000000000000000000000000000000000dEaD", await deployCatalog(owner));
  g = { client, chain: foundry, account: d.account, desk: d.desk, agent, riskOfficer, broadcaster };
});

after(() => anvil?.kill());

test("withdrawals: small paid, large held then approved or cancelled", { skip: !hasAnvil }, async () => {
  const payee: Address = "0x000000000000000000000000000000000000a9e7";
  const balance = () => client.readContract({ address: d.usdc, abi: erc20Abi, functionName: "balanceOf", args: [payee] });
  assert.equal((await proposeWithdrawal(g, payee, 500n * USDC)).status, "executed");
  assert.equal(await balance(), 500n * USDC);
  const held = await proposeWithdrawal(g, payee, 501n * USDC);
  assert.equal(held.status, "held");
  assert.equal(await balance(), 500n * USDC);
  await assert.rejects(approve({ ...g, riskOfficer: g.agent }, held.txId), RejectedOnChain);
  assert.equal((await approve(g, held.txId)).status, "executed");
  assert.equal(await balance(), 1001n * USDC);
  const second = await proposeWithdrawal(g, payee, 900n * USDC);
  assert.equal((await cancel(g, second.txId)).status, "cancelled");
  assert.equal(await balance(), 1001n * USDC);
  await assert.rejects(proposeWithdrawal(g, payee, 100n * USDC, d.rogueDesk), RejectedOnChain);
});

test("agent cannot call the desk directly", { skip: !hasAnvil }, async () => {
  await assert.rejects(
    g.agent.writeContract({
      address: d.desk,
      abi: parseAbi(["function withdraw(address,uint256)"]),
      functionName: "withdraw",
      args: [g.agent.account!.address, 1n],
      account: g.agent.account!,
      chain: foundry,
    }),
  );
});
