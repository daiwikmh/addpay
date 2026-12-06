import type { HeldWithdrawal, Judgement } from "shared";
import { keccak256, toUtf8Bytes } from "ethers";
import { jsonFile } from "./store";

export interface TaskMeta {
  title: string;
  brief: string;
  rubric: string;
  postTx: string | null;
  settleTx: string | null;
  byArbiter: boolean;
}

export interface Meta {
  tasks: Record<string, TaskMeta>;
  judgements: Record<string, Judgement>;
  commitTx: Record<string, string>;
  ens: Record<string, string>;
  registrations: Record<string, number>;
  held: HeldWithdrawal[];
}

export const specHashOf = (spec: { title: string; brief: string; rubric: string }) =>
  keccak256(toUtf8Bytes(JSON.stringify({ title: spec.title, brief: spec.brief, rubric: spec.rubric })));

export const knownTask = (meta: { data: Meta }, id: number, specHash: string) => {
  const info = meta.data.tasks[id];
  return info !== undefined && specHashOf(info).toLowerCase() === specHash.toLowerCase();
};

export const commitKey = (id: number, agent: string) => `${id}:${agent.toLowerCase()}`;

export function createMeta(file = new URL("../data/meta.json", import.meta.url)) {
  const store = jsonFile<Meta>(file, { tasks: {}, judgements: {}, commitTx: {}, ens: {}, registrations: {}, held: [] });
  store.value.registrations ??= {};
  return {
    data: store.value,
    save: store.save,
    task: (id: number, patch: Partial<TaskMeta>) => {
      const current = store.value.tasks[id] ?? { title: `Task #${id}`, brief: "", rubric: "", postTx: null, settleTx: null, byArbiter: false };
      store.value.tasks[id] = { ...current, ...patch };
      store.save();
    },
  };
}

export type MetaStore = ReturnType<typeof createMeta>;
