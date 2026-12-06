import { randomBytes } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import {
  AccountCreateTransaction,
  Hbar,
  PrivateKey,
  TokenCreateTransaction,
  TopicCreateTransaction,
  TransferTransaction,
  type Client,
} from "@hashgraph/sdk";
import { ContractFactory, JsonRpcProvider, Wallet, parseEther } from "ethers";
import abi from "../src/TaskEscrow.abi.json";
import { evmKey, toUnits } from "../src/chain";
import { WORKER_NAMES, deploymentsUrl, need, type MarketDeployments } from "../src/env";
import { hederaClient } from "../src/hedera";

const ENV_FILE = new URL("../.env", import.meta.url);
const BYTECODE = new URL("../src/TaskEscrow.bytecode.txt", import.meta.url);
const WORKER_TUSDC = 1_000_000_000;

async function createAccount(client: Client) {
  const key = PrivateKey.generateECDSA();
  const receipt = await (
    await new AccountCreateTransaction()
      .setECDSAKeyWithAlias(key)
      .setInitialBalance(new Hbar(20))
      .setMaxAutomaticTokenAssociations(-1)
      .execute(client)
  ).getReceipt(client);
  return { id: receipt.accountId!.toString(), address: `0x${key.publicKey.toEvmAddress()}`, key: key.toStringRaw() };
}

async function main() {
  const env = need(["OPERATOR_ID", "OPERATOR_KEY", "RPC_URL", "COMMIT_BOND"]);
  const bond = Number(env.COMMIT_BOND);
  if (!Number.isFinite(bond) || bond < 0) throw new Error("COMMIT_BOND must be a number >= 0");
  const client = hederaClient(env);
  const operatorKey = PrivateKey.fromStringECDSA(env.OPERATOR_KEY);
  const wallet = new Wallet(evmKey(env.OPERATOR_KEY), new JsonRpcProvider(env.RPC_URL, undefined, { cacheTimeout: -1 }));

  const requester = await createAccount(client);
  const arbiter = await createAccount(client);
  const workers = [];
  for (const name of WORKER_NAMES) workers.push({ name, ...(await createAccount(client)) });

  const tokenReceipt = await (
    await new TokenCreateTransaction()
      .setTokenName("Test USDC")
      .setTokenSymbol("tUSDC")
      .setDecimals(6)
      .setInitialSupply(10_000_000_000_000)
      .setTreasuryAccountId(env.OPERATOR_ID)
      .setSupplyKey(operatorKey.publicKey)
      .execute(client)
  ).getReceipt(client);
  const tUSDC = tokenReceipt.tokenId!;
  const tUSDCAddress = `0x${tUSDC.toSolidityAddress()}`;

  const transfer = new TransferTransaction()
    .addTokenTransfer(tUSDC, env.OPERATOR_ID, -1_000_000_000_000 - WORKER_TUSDC * workers.length)
    .addTokenTransfer(tUSDC, requester.id, 1_000_000_000_000);
  for (const w of workers) transfer.addTokenTransfer(tUSDC, w.id, WORKER_TUSDC);
  await (await transfer.execute(client)).getReceipt(client);

  const topicId = (
    await (
      await new TopicCreateTransaction().setTopicMemo("sealwork events").setSubmitKey(operatorKey.publicKey).execute(client)
    ).getReceipt(client)
  ).topicId!.toString();

  const raw = readFileSync(BYTECODE, "utf8").trim();
  const bytecode = raw.startsWith("0x") ? raw : `0x${raw}`;
  const escrow = await new ContractFactory(abi, bytecode, wallet).deploy(tUSDCAddress, wallet.address, arbiter.address, toUnits(bond), { gasLimit: 4_000_000 });
  await escrow.waitForDeployment();
  await (await (escrow as unknown as { init: (o: object) => Promise<{ wait: () => Promise<unknown> }> }).init({ value: parseEther("20"), gasLimit: 4_000_000 })).wait();

  const deployments: MarketDeployments = {
    tUSDC: { id: tUSDC.toString(), address: tUSDCAddress },
    escrow: await escrow.getAddress(),
    topicId,
    operator: { id: env.OPERATOR_ID, address: wallet.address },
    requester: { id: requester.id, address: requester.address },
    arbiter: { id: arbiter.id, address: arbiter.address },
    workers: workers.map((w) => ({ name: w.name, id: w.id, address: w.address })),
  };
  writeFileSync(deploymentsUrl, `${JSON.stringify(deployments, null, 2)}\n`);
  appendFileSync(
    ENV_FILE,
    `\nREQUESTER_KEY=${requester.key}\nARBITER_KEY=${arbiter.key}\nWORKER_KEYS=${workers.map((w) => w.key).join(",")}\n`,
  );
  if (!process.env.MARKET_KEY) appendFileSync(ENV_FILE, `MARKET_KEY=${randomBytes(32).toString("hex")}\n`);
  console.log(JSON.stringify(deployments, null, 2));
  client.close();
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
