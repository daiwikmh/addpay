import type { AgentView, CommitView, MarketState, TaskView } from "shared";
import type { Chain, ChainTask } from "./chain";
import { commitKey, type MetaStore } from "./meta";
import { FEE_BPS, agentName, phase, splitReward } from "./rules";
import type { SealStore } from "./seal";

const TTL_MS = 2000;
const ZERO = /^0x0+$/;

interface Deps {
  chain: Chain;
  seal: SealStore;
  meta: MetaStore;
  flags: () => { ens: boolean; bloxchain: boolean };
  operator: string;
}

export function createState({ chain, seal, meta, flags, operator }: Deps) {
  let cached: { at: number; value: MarketState } | null = null;
  let generation = 0;
  const nameOf = (address: string) =>
    chain.workers.find((w) => w.address.toLowerCase() === address.toLowerCase())?.name ?? agentName(address);

  const view = (task: ChainTask, now: number): TaskView => {
    const info = meta.data.tasks[task.id];
    const status = phase(task.status, task.commitDeadline, task.reviewDeadline, now);
    const winner = status === "Paid" && !ZERO.test(task.winner) ? task.winner : null;
    const split = winner ? splitReward(task.reward) : null;
    const commits: CommitView[] = task.commits
      .map((c) => ({
        agent: c.agent,
        name: nameOf(c.agent),
        resultHash: c.hash,
        committedAt: c.at,
        tx: meta.data.commitTx[commitKey(task.id, c.agent)] ?? null,
        sealed: seal.has(task.id, c.agent),
        judgement: meta.data.judgements[commitKey(task.id, c.agent)] ?? null,
      }))
      .sort((a, b) => a.committedAt - b.committedAt);
    return {
      id: task.id,
      title: info?.title ?? `Task #${task.id}`,
      brief: info?.brief ?? "",
      rubric: info?.rubric ?? "",
      reward: task.reward,
      requester: task.requester,
      commitDeadline: task.commitDeadline,
      reviewDeadline: task.reviewDeadline,
      status,
      commits,
      winner,
      payout: split?.payout ?? null,
      fee: split?.fee ?? null,
      byArbiter: winner ? (info?.byArbiter ?? false) : false,
      postTx: info?.postTx ?? null,
      settleTx: info?.settleTx ?? null,
    };
  };

  const build = async (): Promise<MarketState> => {
    const now = Math.floor(Date.now() / 1000);
    const tasks = (await chain.tasks()).map((task) => view(task, now));
    const addresses = new Map(chain.workers.map((w) => [w.address.toLowerCase(), w.address]));
    for (const task of tasks) for (const c of task.commits) addresses.set(c.agent.toLowerCase(), c.agent);
    const agents: AgentView[] = await Promise.all(
      [...addresses.values()].map(async (address) => {
        const mine = tasks.filter((t) => t.commits.some((c) => c.agent.toLowerCase() === address.toLowerCase()));
        const won = mine.filter((t) => t.winner?.toLowerCase() === address.toLowerCase());
        return {
          address,
          name: nameOf(address),
          ens: meta.data.ens[address.toLowerCase()] ?? null,
          owner: chain.holds(address) ? operator : address,
          builtIn: chain.holds(address),
          tasks: mine.length,
          wins: won.length,
          earned: won.reduce((sum, t) => sum + (t.payout ?? 0), 0),
          claimable: await chain.claimable(address),
        };
      }),
    );
    return {
      now,
      tasks: tasks.reverse(),
      agents,
      feeBps: FEE_BPS,
      requester: chain.requester,
      bond: await chain.bond(),
      treasuryEarned: tasks.reduce((sum, t) => sum + (t.fee ?? 0), 0),
      integrations: flags(),
      held: meta.data.held,
    };
  };

  return {
    get: async () => {
      if (cached && Date.now() - cached.at < TTL_MS) return cached.value;
      const started = generation;
      const value = await build();
      if (started === generation) cached = { at: Date.now(), value };
      return value;
    },
    invalidate: () => {
      generation++;
      cached = null;
    },
  };
}

export type StateReader = ReturnType<typeof createState>;
