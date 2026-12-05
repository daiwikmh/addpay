import type { StressRow } from "shared";

export const BOUNDS = { minHoldback: 2000, maxHoldback: 7000, capBps: 11200, maxAdvancePerGpu: 5000 };
const HOURS = 720;
const PAYBACK_MONTHS = 7.5;
const ADVANCE_MONTHS = 6;

export interface Band {
  lo: number;
  hi: number;
  mid: number;
}

interface OfferBand {
  advance: number;
  capBps: number;
  cap: number;
  holdback: Band;
  maxHoldbackBps: number;
  stress: StressRow[];
}

interface LoanTerms {
  gpus: number;
  holdbackBps: number;
  maxHoldbackBps: number;
}

type FloorStatus = "ok" | "stepup" | "default";

const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));
const floor100 = (value: number) => Math.floor(value / 100) * 100;

export function monthly(gpus: number, price: number, util: number): number {
  return Math.round(gpus * price * HOURS * util * 100) / 100;
}

export function stressTable(gpus: number, price: number, util: number, cap: number, holdbackBps: number): StressRow[] {
  const cases: [string, number, number][] = [
    ["base", price, util],
    ["price −30%", price * 0.7, util],
    ["util −20%", price, util * 0.8],
    ["both", price * 0.7, util * 0.8],
  ];
  return cases.map(([name, p, u]) => {
    const m = monthly(gpus, p, u);
    const payment = (m * holdbackBps) / 1e4;
    return { name, monthly: m, payment, months: cap / payment };
  });
}

export function offerBand(gpus: number, price: number, util: number, poolAvailable: number): OfferBand {
  const base = monthly(gpus, price, util);
  const stressed = monthly(gpus, price * 0.7, util * 0.8);
  const advance = floor100(Math.min(ADVANCE_MONTHS * stressed, gpus * BOUNDS.maxAdvancePerGpu, poolAvailable));
  const cap = (advance * BOUNDS.capBps) / 1e4;
  const mid = Math.round(clamp((cap / (PAYBACK_MONTHS * base)) * 1e4, BOUNDS.minHoldback, BOUNDS.maxHoldback));
  const holdback = {
    lo: clamp(mid - 500, BOUNDS.minHoldback, BOUNDS.maxHoldback),
    hi: clamp(mid + 500, BOUNDS.minHoldback, BOUNDS.maxHoldback),
    mid,
  };
  return {
    advance,
    capBps: BOUNDS.capBps,
    cap,
    holdback,
    maxHoldbackBps: Math.min(mid + 1500, BOUNDS.maxHoldback),
    stress: stressTable(gpus, price, util, cap, mid),
  };
}

export interface Baseline {
  monthly: number;
  holdbackBps: number;
  index: number;
}

export function repriceBand(loan: LoanTerms, baseline: Baseline, price: number, util: number): Band | null {
  const current = monthly(loan.gpus, price, util);
  const target = Math.round(clamp((baseline.holdbackBps * baseline.monthly) / current, BOUNDS.minHoldback, loan.maxHoldbackBps));
  if (Math.abs(target - loan.holdbackBps) < 250) return null;
  const lo = clamp(target - 300, BOUNDS.minHoldback, loan.maxHoldbackBps);
  return { lo, hi: target, mid: target };
}

export function floorStatus(daysSincePayout: number): FloorStatus {
  if (daysSincePayout >= 90) return "default";
  if (daysSincePayout >= 30) return "stepup";
  return "ok";
}

export const HEDGE_TRIGGER = 0.9;
export const HEDGE_STRIKE = 0.95;

export function hedgeSize(gpus: number, util: number, remaining: number, holdbackBps: number, index: number) {
  const payment = (monthly(gpus, index, util) * holdbackBps) / 1e4;
  const gpuHours = Math.round(gpus * HOURS * util * (remaining / payment));
  const strike = Math.round(HEDGE_STRIKE * index * 1e4) / 1e4;
  return { gpuHours, strike, notional: Math.round(gpuHours * strike) };
}
