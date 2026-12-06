import type { DegradeLevel } from "shared";

export interface Floors {
  inputs: number;
  commits: number;
  resume: number;
}

const finite = (value: number, name: string) => {
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be a non-negative number`);
  return value;
};

export const quotePrice = (costEstimate: number, targetMarginBps: number, balance: number, reserve: number) => {
  const cost = finite(costEstimate, "costEstimate");
  const margin = finite(targetMarginBps, "targetMarginBps");
  const shortfall = reserve > 0 ? Math.min(1, Math.max(0, (reserve - Math.max(0, balance)) / reserve)) : 0;
  return Math.max(1, Math.ceil(cost * (1 + margin / 10_000) * (1 + shortfall)));
};

export const degradeNext = (previous: DegradeLevel, balance: number, floors: Floors): DegradeLevel => {
  const clears = (floor: number, held: boolean) => balance >= (held ? floor * (1 + floors.resume) : floor);
  if (!clears(floors.commits, previous === "no-commits")) return "no-commits";
  if (!clears(floors.inputs, previous !== "normal")) return "no-inputs";
  return "normal";
};

export const mayBuyInputs = (level: DegradeLevel) => level === "normal";

export const mayCommit = (level: DegradeLevel) => level !== "no-commits";
