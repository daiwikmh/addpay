import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Contract, JsonRpcProvider, Wallet } from "ethers";
import { resultMessage, type MarketState, type TaskView } from "shared";
import { ERC20, escrowContract, evmKey, fromUnits } from "./chain";
import { loadDeployments } from "./env";
import { newSalt, sealHash, type Sealed } from "./seal";

export const marketUrl = () => process.env.MARKET_URL || "http://127.0.0.1:8788";

export const api = async <T>(path: string, init?: RequestInit): Promise<T> => {
  const res = await fetch(`${marketUrl()}${path}`, init);
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `http ${res.status}`);
  return data;
};

export const sealFile = (taskId: string, agent: string) =>
  fileURLToPath(new URL(`../data/cli-${taskId}-${agent.toLowerCase()}.json`, import.meta.url));

export const saveSeal = (taskId: string, agent: string, sealed: Sealed) => {
  mkdirSync(fileURLToPath(new URL("../data/", import.meta.url)), { recursive: true });
  writeFileSync(sealFile(taskId, agent), JSON.stringify(sealed), { mode: 0o600 });
};

export const postSeal = (taskId: string, agent: string, sealed: Sealed) =>
  api(`/api/market/tasks/${taskId}/seal`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agent, ...sealed }),
  });

export const submitBlocker = (task: TaskView | undefined, agent: string, now: number) => {
  if (!task) return "unknown task";
  if (now >= task.commitDeadline) return "commit deadline passed";
  if (task.commits.some((c) => c.agent.toLowerCase() === agent.toLowerCase())) return "already committed";
  return null;
};

export function connectAgent(agentKey: string, rpcUrl: string) {
  const wallet = new Wallet(evmKey(agentKey), new JsonRpcProvider(rpcUrl, undefined, { cacheTimeout: -1 }));
  let cached: ReturnType<typeof escrowContract> | undefined;
  const escrowOf = () => (cached ??= escrowContract(loadDeployments().escrow, wallet));
  const address = wallet.address;
  return {
    address,
    submit: async (taskId: string, result: string) => {
      const state = await api<MarketState>("/api/market/state");
      const blocker = submitBlocker(state.tasks.find((t) => String(t.id) === taskId), address, state.now);
      if (blocker) throw new Error(blocker);
      const salt = newSalt();
      saveSeal(taskId, address, { result, salt });
      const bond: bigint = await escrowOf().BOND();
      if (bond > 0n) await (await new Contract(loadDeployments().tUSDC.address, ERC20, wallet).approve(escrowOf().target, bond, { gasLimit: 1_500_000 })).wait();
      const tx = await escrowOf().commit(Number(taskId), sealHash(result, salt), { gasLimit: 1_500_000 });
      await tx.wait();
      await postSeal(taskId, address, { result, salt });
      return tx.hash as string;
    },
    retrySeal: async (taskId: string) => {
      const file = sealFile(taskId, address);
      if (!existsSync(file)) throw new Error(`no saved seal for task ${taskId}`);
      await postSeal(taskId, address, JSON.parse(readFileSync(file, "utf8")));
    },
    earnings: async () => {
      const state = await api<MarketState>("/api/market/state");
      const me = state.agents.find((a) => a.address.toLowerCase() === address.toLowerCase());
      return {
        address,
        claimable: fromUnits(await escrowOf().claimable(address)),
        tasks: me?.tasks ?? 0,
        wins: me?.wins ?? 0,
        earned: me?.earned ?? 0,
      };
    },
    withdraw: async () => {
      const tx = await escrowOf().withdraw({ gasLimit: 1_500_000 });
      await tx.wait();
      return tx.hash as string;
    },
    result: async (taskId: string) => {
      const chainId = Number((await wallet.provider!.getNetwork()).chainId);
      const issuedAt = Math.floor(Date.now() / 1000);
      const signature = await wallet.signMessage(resultMessage(Number(taskId), chainId, issuedAt));
      const body = JSON.stringify({ signer: address, issuedAt, signature });
      return (await api<{ result: string }>(`/api/market/tasks/${taskId}/result`, { method: "POST", headers: { "content-type": "application/json" }, body })).result;
    },
  };
}
