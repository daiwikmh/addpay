import type { Chain, ChainTask } from "./chain";
import type { MarketEventInput } from "./events";
import type { Judge } from "./judge";
import { commitKey, knownTask, type MetaStore } from "./meta";
import { arbitrationPlan } from "./rules";
import type { SealStore } from "./seal";
import { sanitize } from "./env";
import type { createWorkers } from "./workers";

const TICK_MS = 5000;
const MAX_ATTEMPTS = 5;
const BACKOFF_MS = 10_000;
const JUDGE_CAP_MS = 60_000;
const ARBITER_GRACE_SECS = 86_400;

interface Deps {
  chain: Chain;
  judge: Judge;
  seal: SealStore;
  meta: MetaStore;
  workers: ReturnType<typeof createWorkers>;
  emit: (event: MarketEventInput) => Promise<number | null>;
  invalidate: () => void;
  settled: (agents: string[]) => void;
}

export function createTick({ chain, judge, seal, meta, workers, emit, invalidate, settled }: Deps) {
  let running = false;
  const failures = new Map<string, { attempts: number; next: number }>();
  const skipped = new Set<number>();

  const unjudgeable = (key: string) => (failures.get(key)?.attempts ?? 0) >= MAX_ATTEMPTS;

  const judgeAll = async (task: ChainTask) => {
    const info = meta.data.tasks[task.id];
    const stop = Date.now() + JUDGE_CAP_MS;
    for (const commit of task.commits) {
      const key = commitKey(task.id, commit.agent);
      if (meta.data.judgements[key] || !seal.has(task.id, commit.agent) || unjudgeable(key)) continue;
      const failed = failures.get(key);
      if (failed && Date.now() < failed.next) continue;
      if (Date.now() >= stop) return;
      const verdict = await judge(info, seal.peek(task.id, commit.agent) ?? "");
      if (!verdict) {
        const attempts = (failed?.attempts ?? 0) + 1;
        failures.set(key, { attempts, next: Date.now() + BACKOFF_MS * 2 ** attempts });
        if (attempts >= MAX_ATTEMPTS) console.error(`judge task ${task.id} ${commit.agent}: unjudgeable`);
        continue;
      }
      const seq = await emit({
        v: 1,
        kind: "judged",
        taskId: task.id,
        agent: commit.agent,
        detail: `score ${verdict.score} ${verdict.pass ? "pass" : "fail"}: ${verdict.summary}`,
        tx: null,
      });
      meta.data.judgements[key] = { ...verdict, seq };
      meta.save();
      invalidate();
    }
  };

  const step = async (task: ChainTask, now: number) => {
    if (task.status !== 0) return;
    if (!knownTask(meta, task.id, task.specHash)) {
      if (!skipped.has(task.id)) {
        skipped.add(task.id);
        console.error(`tick task ${task.id}: no matching meta, skipped`);
      }
      return;
    }
    if (now < task.commitDeadline) return workers.consider(task, now);
    if (task.commitCount === 0) {
      const tx = await chain.refund(task.id);
      meta.task(task.id, { settleTx: tx });
      invalidate();
      await emit({ v: 1, kind: "refunded", taskId: task.id, agent: null, detail: "no commits, requester refunded", tx });
      return;
    }
    if (now >= task.reviewDeadline + ARBITER_GRACE_SECS) {
      const tx = await chain.refundStale(task.id);
      meta.task(task.id, { settleTx: tx });
      invalidate();
      await emit({ v: 1, kind: "refunded", taskId: task.id, agent: null, detail: "review expired, requester refunded", tx });
      return;
    }
    await judgeAll(task);
    if (now < task.reviewDeadline) return;
    const plan = arbitrationPlan(
      task.commits.map((c) => {
        const key = commitKey(task.id, c.agent);
        return {
          agent: c.agent,
          sealed: seal.has(task.id, c.agent),
          verdict: meta.data.judgements[key] ?? null,
          unjudgeable: unjudgeable(key),
          committedAt: c.at,
        };
      }),
    );
    if (plan.action === "wait") return;
    const winner = plan.winner;
    const tx = await chain.arbitrate(task.id, winner);
    meta.task(task.id, { settleTx: tx, byArbiter: true });
    invalidate();
    await emit({
      v: 1,
      kind: winner ? "arbitrated" : "refunded",
      taskId: task.id,
      agent: winner,
      detail: winner ? "arbiter awarded highest passing score" : "no passing result, requester refunded",
      tx,
    });
    if (winner) settled([winner]);
  };

  const run = async () => {
    if (running) return;
    running = true;
    try {
      const now = Math.floor(Date.now() / 1000);
      for (const task of await chain.tasks()) {
        try {
          await step(task, now);
        } catch (error) {
          console.error(`tick task ${task.id}: ${sanitize(error instanceof Error ? error.message : String(error))}`);
        }
      }
    } catch (error) {
      console.error(`tick: ${sanitize(error instanceof Error ? error.message : String(error))}`);
    } finally {
      running = false;
    }
  };

  return { start: () => setInterval(run, TICK_MS), run };
}
