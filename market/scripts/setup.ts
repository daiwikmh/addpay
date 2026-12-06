import { randomBytes } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { Contract, ContractFactory, JsonRpcProvider, Wallet, parseEther, type InterfaceAbi } from "ethers";
import escrowAbi from "../src/TaskEscrow.abi.json";
import tokenAbi from "../src/TestUSDC.abi.json";
import { ERC20, evmKey, toUnits } from "../src/chain";
import { WORKER_NAMES, deploymentsUrl, need, type MarketDeployments } from "../src/env";

const ENV_FILE = new URL("../.env", import.meta.url);
const FUND_ETH = "0.005";
const REQUESTER_TUSDC = 1_000_000;
const WORKER_TUSDC = 1_000;

const bytecode = (name: string) => {
  const raw = readFileSync(new URL(`../src/${name}.bytecode.txt`, import.meta.url), "utf8").trim();
  return raw.startsWith("0x") ? raw : `0x${raw}`;
};

async function main() {
  const env = need(["OPERATOR_KEY", "RPC_URL", "COMMIT_BOND"]);
  const bond = Number(env.COMMIT_BOND);
  if (!Number.isFinite(bond) || bond < 0) throw new Error("COMMIT_BOND must be a number >= 0");
  const provider = new JsonRpcProvider(env.RPC_URL, undefined, { cacheTimeout: -1 });
  const operator = new Wallet(evmKey(env.OPERATOR_KEY), provider);
  const chainId = Number((await provider.getNetwork()).chainId);

  const requester = Wallet.createRandom();
  const arbiter = Wallet.createRandom();
  const workers = WORKER_NAMES.map((name) => ({ name, wallet: Wallet.createRandom() }));

  const deploy = async (abi: unknown, code: string, args: unknown[]) => {
    const contract = await new ContractFactory(abi as InterfaceAbi, code, operator).deploy(...args);
    await contract.waitForDeployment();
    return contract.getAddress();
  };
  const tUSDC = await deploy(tokenAbi, bytecode("TestUSDC"), []);
  const escrow = await deploy(escrowAbi, bytecode("TaskEscrow"), [tUSDC, operator.address, arbiter.address, toUnits(bond)]);

  const token = new Contract(tUSDC, ERC20, operator);
  const fund = async (address: string, tusdc: number) => {
    await (await operator.sendTransaction({ to: address, value: parseEther(FUND_ETH) })).wait();
    if (tusdc > 0) await (await token.mint(address, toUnits(tusdc))).wait();
  };
  await fund(requester.address, REQUESTER_TUSDC);
  await fund(arbiter.address, 0);
  for (const w of workers) await fund(w.wallet.address, WORKER_TUSDC);

  const deployments: MarketDeployments = {
    chainId,
    tUSDC,
    escrow,
    operator: operator.address,
    requester: requester.address,
    arbiter: arbiter.address,
    workers: workers.map((w) => ({ name: w.name, address: w.wallet.address })),
  };
  writeFileSync(deploymentsUrl, `${JSON.stringify(deployments, null, 2)}\n`);
  appendFileSync(
    ENV_FILE,
    `\nREQUESTER_KEY=${requester.privateKey}\nARBITER_KEY=${arbiter.privateKey}\nWORKER_KEYS=${workers.map((w) => w.wallet.privateKey).join(",")}\n`,
  );
  if (!process.env.MARKET_KEY) appendFileSync(ENV_FILE, `MARKET_KEY=${randomBytes(32).toString("hex")}\n`);
  console.log(JSON.stringify(deployments, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
