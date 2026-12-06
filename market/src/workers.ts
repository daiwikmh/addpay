import type { Chain, ChainTask } from "./chain";
import type { MarketEventInput } from "./hcs";
import type { Llm } from "./judge";
import { commitKey, knownTask, type MetaStore } from "./meta";
import type { SealStore } from "./seal";
import { newSalt, sealHash } from "./seal";

const STAGGER_MS = 3000;
const WORK_TIMEOUT_MS = 20_000;
const MIN_SECS_LEFT = 10;
const MAX_COMMITS = 16;
const BACKOFF_MS = 15_000;
const BACKOFF_CAP_MS = 300_000;

interface Deps {
  chain: Chain;
  llm: Llm;
  seal: SealStore;
  meta: MetaStore;
  emit: (event: MarketEventInput) => Promise<number | null>;
  invalidate: () => void;
  prompt: (name: string) => string | null;
  canCommit?: (address: string) => boolean;
  context?: (name: string, taskId: number) => Promise<string>;
}

export function createWorkers({ chain, llm, seal, meta, emit, invalidate, prompt, canCommit, context }: Deps) {
  const running = new Set<string>();
  const failed = new Map<string, { attempts: number; next: number }>();

  const answer = async (name: string, task: ChainTask) => {
    const info = meta.data.tasks[task.id];
    const base = info ? `${info.title}\n\n${info.brief}` : `Task #${task.id}`;
    const brief = base + ((await context?.(name, task.id).catch(() => "")) ?? "");
    const fallback = `${name} fallback answer for task ${task.id}: ${brief.slice(0, 200)}`;
    try {
      return (await llm(prompt(name) ?? "", brief, 900, WORK_TIMEOUT_MS)) || fallback;
    } catch {
      return fallback;
    }
  };

  const run = async (index: number, task: ChainTask) => {
    const worker = chain.workers[index];
    const prior = seal.get(task.id, worker.address);
    const result = prior?.result ?? (await answer(worker.name, task));
    const salt = prior?.salt ?? newSalt();
    if (!prior) seal.put(task.id, worker.address, { result, salt });
    const tx = await chain.commit(worker.address, task.id, sealHash(result, salt));
    meta.data.commitTx[commitKey(task.id, worker.address)] = tx;
    meta.save();
    invalidate();
    await emit({ v: 1, kind: "committed", taskId: task.id, agent: worker.address, detail: `${worker.name} committed`, tx });
  };

  return {
    consider: (task: ChainTask, now: number) => {
      if (task.status !== 0 || task.commitDeadline - now < MIN_SECS_LEFT || task.commitCount >= MAX_COMMITS) return;
      if (!knownTask(meta, task.id, task.specHash)) return;
      chain.workers.forEach((worker, index) => {
        if (prompt(worker.name) === null) return;
        const key = commitKey(task.id, worker.address);
        const committed = task.commits.some((c) => c.agent.toLowerCase() === worker.address.toLowerCase());
        if (committed || running.has(key) || (canCommit && !canCommit(worker.address))) return;
        if (Date.now() < (failed.get(key)?.next ?? 0)) return;
        running.add(key);
        setTimeout(() => {
          run(index, task)
            .then(() => failed.delete(key))
            .catch((error) => {
              const attempts = (failed.get(key)?.attempts ?? 0) + 1;
              failed.set(key, { attempts, next: Date.now() + Math.min(BACKOFF_CAP_MS, BACKOFF_MS * 2 ** attempts) });
              console.error(`worker ${worker.name} task ${task.id}: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
            })
            .finally(() => running.delete(key));
        }, index * STAGGER_MS);
      });
    },
  };
}
