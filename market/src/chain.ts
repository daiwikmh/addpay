import {
  Contract,
  JsonRpcProvider,
  Wallet,
  ZeroAddress,
  formatEther,
  formatUnits,
  parseUnits,
  type ContractRunner,
  type TransactionResponse,
  type InterfaceAbi,
  type Log,
} from "ethers";
import abi from "./TaskEscrow.abi.json";
import { WORKER_NAMES, type Env, type MarketDeployments } from "./env";

export const ERC20 = [
  "function approve(address,uint256) returns (bool)",
  "function transfer(address,uint256) returns (bool)",
  "function mint(address,uint256)",
];
const GAS = { gasLimit: 1_500_000 };
const TX_TIMEOUT_MS = 60_000;

const withTimeout = <T>(promise: Promise<T>, label: string): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out`)), TX_TIMEOUT_MS);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });

export const toUnits = (value: number) => parseUnits(value.toFixed(6), 6);
export const fromUnits = (value: bigint) => Number(formatUnits(value, 6));
export const evmKey = (key: string) => {
  const hex = key.trim().replace(/^0x/, "");
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error("key must be 32 bytes hex");
  return `0x${hex}`;
};
export const escrowContract = (address: string, runner: ContractRunner) => new Contract(address, abi as InterfaceAbi, runner);

export interface ChainCommit {
  agent: string;
  hash: string;
  at: number;
}

export interface ChainTask {
  id: number;
  requester: string;
  reward: number;
  commitDeadline: number;
  reviewDeadline: number;
  specHash: string;
  status: number;
  winner: string;
  commitCount: number;
  commits: ChainCommit[];
}

export function createChain(env: Pick<Env, "RPC_URL" | "OPERATOR_KEY" | "REQUESTER_KEY" | "ARBITER_KEY" | "WORKER_KEYS">, ids: MarketDeployments) {
  const provider = new JsonRpcProvider(env.RPC_URL, undefined, { cacheTimeout: -1 });
  const operator = new Wallet(evmKey(env.OPERATOR_KEY), provider);
  const requester = new Wallet(evmKey(env.REQUESTER_KEY), provider);
  const arbiter = new Wallet(evmKey(env.ARBITER_KEY), provider);
  const workers: { name: string; wallet: Wallet }[] = env.WORKER_KEYS.map((key, i) => ({ name: WORKER_NAMES[i], wallet: new Wallet(evmKey(key), provider) }));
  const escrow = escrowContract(ids.escrow, provider);
  const usdc = new Contract(ids.tUSDC, ERC20, provider);
  const finished = new Map<number, ChainTask>();
  let bondCache: bigint | null = null;
  const bondUnits = async () => (bondCache ??= (await escrow.BOND()) as bigint);
  let tail: Promise<unknown> = Promise.resolve();

  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn);
    tail = run.catch(() => undefined);
    return run;
  };

  const send = async (pending: Promise<TransactionResponse>) => {
    const tx = await withTimeout(pending, "tx submit");
    const receipt = await withTimeout(tx.wait(), "tx receipt");
    if (!receipt || receipt.status !== 1) throw new Error(`tx failed ${tx.hash}`);
    return { hash: tx.hash, logs: receipt.logs as Log[] };
  };

  const withdrawn = async (wallet: Wallet) => {
    const { hash, logs } = await send(as(wallet).withdraw(GAS));
    for (const log of logs) {
      if (log.address.toLowerCase() !== ids.escrow.toLowerCase()) continue;
      const parsed = escrow.interface.parseLog(log);
      if (parsed?.name === "Withdrawn") return { hash, units: parsed.args.amount as bigint };
    }
    throw new Error("no Withdrawn event");
  };

  const as = (wallet: Wallet, contract: Contract = escrow) => contract.connect(wallet) as Contract;

  const walletOf = (address: string) => {
    const found = workers.find((w) => w.wallet.address.toLowerCase() === address.toLowerCase());
    if (!found) throw new Error("agent key not held by server");
    return found.wallet;
  };

  const readTask = async (id: number): Promise<ChainTask> => {
    const cached = finished.get(id);
    if (cached) return cached;
    const r = await escrow.tasks(id);
    const commitCount = Number(r[7]);
    const agents: string[] = commitCount ? await escrow.committers(id) : [];
    const commits = await Promise.all(
      agents.map(async (agent) => {
        const c = await escrow.commitOf(id, agent);
        return { agent, hash: c[0] as string, at: Number(c[1]) };
      }),
    );
    const task: ChainTask = {
      id,
      requester: r[0],
      reward: fromUnits(r[1]),
      commitDeadline: Number(r[2]),
      reviewDeadline: Number(r[3]),
      specHash: r[4],
      status: Number(r[5]),
      winner: r[6],
      commitCount,
      commits,
    };
    if (task.status !== 0) finished.set(id, task);
    return task;
  };

  return {
    requester: requester.address,
    get workers() {
      return workers.map((w) => ({ name: w.name, address: w.wallet.address }));
    },
    addWorker: (name: string, key: string) => {
      const wallet = new Wallet(evmKey(key), provider);
      if (!workers.some((w) => w.wallet.address === wallet.address)) workers.push({ name, wallet });
      return wallet.address;
    },
    tasks: async (): Promise<ChainTask[]> => {
      const next = Number(await escrow.nextId());
      return Promise.all(Array.from({ length: Math.max(0, next - 1) }, (_, i) => readTask(i + 1)));
    },
    task: readTask,
    claimable: async (address: string) => fromUnits(await escrow.claimable(address)),
    bond: async () => fromUnits(await bondUnits()),
    post: (reward: number, commitDeadline: number, reviewDeadline: number, specHash: string) =>
      serial(async () => {
        await send(as(requester, usdc).approve(ids.escrow, toUnits(reward), GAS));
        const { hash, logs } = await send(as(requester).post(toUnits(reward), commitDeadline, reviewDeadline, specHash, GAS));
        for (const log of logs) {
          if (log.address.toLowerCase() !== ids.escrow.toLowerCase()) continue;
          const parsed = escrow.interface.parseLog(log);
          if (parsed?.name === "Posted") return { hash, id: Number(parsed.args.id) };
        }
        throw new Error("no Posted event");
      }),
    commit: (agent: string, id: number, hash: string) =>
      serial(async () => {
        const wallet = walletOf(agent);
        const bond = await bondUnits();
        if (bond > 0n) await send(as(wallet, usdc).approve(ids.escrow, bond, GAS));
        return (await send(as(wallet).commit(id, hash, GAS))).hash;
      }),
    award: (id: number, agent: string) => serial(async () => (await send(as(requester).award(id, agent, GAS))).hash),
    arbitrate: (id: number, agent: string | null) =>
      serial(async () => (await send(as(arbiter).arbitrate(id, agent ?? ZeroAddress, GAS))).hash),
    refundStale: (id: number) => serial(async () => (await send(as(arbiter).refundStale(id, GAS))).hash),
    refund: (id: number) => serial(async () => (await send(as(arbiter).refund(id, GAS))).hash),
    withdraw: (agent: string) =>
      serial(async () => {
        const { hash, units } = await withdrawn(walletOf(agent));
        return { hash, amount: fromUnits(units) };
      }),
    withdrawTo: (agent: string, to: string) =>
      serial(async () => {
        const wallet = walletOf(agent);
        const { hash, units } = await withdrawn(wallet);
        const sweep = await send(as(wallet, usdc).transfer(to, units, GAS));
        return { hash, sweep: sweep.hash, amount: fromUnits(units) };
      }),
    fund: (address: string, wei: bigint, units: bigint) =>
      serial(async () => {
        if (wei > 0n) await send(operator.sendTransaction({ to: address, value: wei }));
        if (units > 0n) await send(as(operator, usdc).mint(address, units, GAS));
      }),
    chainId: async () => Number((await provider.getNetwork()).chainId),
    gasCost: async (hash: string) => {
      const receipt = await provider.getTransactionReceipt(hash);
      return receipt ? Number(formatEther(receipt.gasUsed * receipt.gasPrice)) : null;
    },
    holds: (address: string) => workers.some((w) => w.wallet.address.toLowerCase() === address.toLowerCase()),
  };
}

export type Chain = ReturnType<typeof createChain>;
