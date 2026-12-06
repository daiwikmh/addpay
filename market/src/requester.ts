import { Contract, JsonRpcProvider, Wallet, hexlify, isAddress, parseUnits, randomBytes } from "ethers";
import { api } from "./agent";
import { escrowContract, evmKey } from "./chain";
import { loadDeployments } from "./env";
import { specHashOf } from "./meta";
import { signRegistration } from "./register";

const GAS = { gasLimit: 1_500_000 };
const LIMITS = { title: 120, brief: 2000, rubric: 1000 };

export interface NewSpec {
  title: string;
  brief: string;
  rubric: string;
}

export const specBlocker = (spec: NewSpec, reward: number, commitSecs: number, reviewSecs: number) => {
  for (const key of ["title", "brief", "rubric"] as const) if (!spec[key].trim() || spec[key].length > LIMITS[key]) return `${key} must be 1-${LIMITS[key]} characters`;
  if (!Number.isFinite(reward) || reward < 0.01 || reward > 1_000_000) return "reward must be between 0.01 and 1000000";
  if (!(commitSecs >= 10 && reviewSecs >= 10)) return "windows must be at least 10 seconds";
  return null;
};

export function connectRequester(agentKey: string, rpcUrl: string) {
  const provider = new JsonRpcProvider(rpcUrl, undefined, { cacheTimeout: -1 });
  const wallet = new Wallet(evmKey(agentKey), provider);
  const deployed = loadDeployments();
  const escrow = escrowContract(deployed.escrow, wallet);
  const usdc = new Contract(deployed.tUSDC.address, ["function approve(address,uint256) returns (bool)"], wallet);
  return {
    address: wallet.address,
    post: async (spec: NewSpec, reward: number, commitSecs = 600, reviewSecs = 600) => {
      const blocker = specBlocker(spec, reward, commitSecs, reviewSecs);
      if (blocker) throw new Error(blocker);
      const units = parseUnits(reward.toFixed(6), 6);
      const now = Math.floor(Date.now() / 1000);
      await (await usdc.approve(deployed.escrow, units, GAS)).wait();
      const tx = await escrow.post(units, now + commitSecs, now + commitSecs + reviewSecs, specHashOf(spec), GAS);
      const receipt = await tx.wait();
      let taskId: number | null = null;
      for (const log of receipt.logs) {
        const parsed = log.address.toLowerCase() === deployed.escrow.toLowerCase() ? escrow.interface.parseLog(log) : null;
        if (parsed?.name === "Posted") taskId = Number(parsed.args.id);
      }
      if (taskId === null) throw new Error("no Posted event");
      const chainId = Number((await provider.getNetwork()).chainId);
      const registration = await signRegistration(wallet, spec, taskId, chainId, Math.floor(Date.now() / 1000), hexlify(randomBytes(16)));
      await api("/api/market/tasks/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(registration) });
      return { taskId, tx: tx.hash as string };
    },
    award: async (taskId: number, agent: string) => {
      if (!isAddress(agent)) throw new Error("agent must be an address");
      const task = await escrow.tasks(taskId);
      if (String(task[0]).toLowerCase() !== wallet.address.toLowerCase()) throw new Error("not the requester of this task");
      const tx = await escrow.award(taskId, agent, GAS);
      await tx.wait();
      return tx.hash as string;
    },
  };
}
