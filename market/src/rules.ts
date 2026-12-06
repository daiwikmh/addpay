import type { TaskStatus } from "shared";

export const FEE_BPS = 200;
export const PASS_MARK = 50;

export const phase = (status: number, commitDeadline: number, reviewDeadline: number, now: number): TaskStatus => {
  if (status === 1) return "Paid";
  if (status === 2) return "Refunded";
  if (now < commitDeadline) return "Open";
  if (now < reviewDeadline) return "Review";
  return "Arbitration";
};

export const splitReward = (reward: number) => {
  const raw = Math.round(reward * 1e6);
  const fee = Math.floor((raw * FEE_BPS) / 10_000);
  return { fee: fee / 1e6, payout: (raw - fee) / 1e6 };
};

export interface Scored {
  agent: string;
  score: number;
  pass: boolean;
  committedAt: number;
}

export function pickWinner(scored: Scored[]): string | null {
  const passing = scored.filter((s) => s.pass);
  passing.sort(
    (a, b) => b.score - a.score || a.committedAt - b.committedAt || a.agent.toLowerCase().localeCompare(b.agent.toLowerCase()),
  );
  return passing[0]?.agent ?? null;
}

export interface Entry {
  agent: string;
  sealed: boolean;
  verdict: { score: number; pass: boolean } | null;
  unjudgeable: boolean;
  committedAt: number;
}

export type Plan = { action: "wait" } | { action: "settle"; winner: string | null };

export function arbitrationPlan(entries: Entry[]): Plan {
  const sealed = entries.filter((e) => e.sealed);
  if (sealed.some((e) => !e.verdict && !e.unjudgeable)) return { action: "wait" };
  const scored = sealed.flatMap((e) => (e.verdict ? [{ agent: e.agent, score: e.verdict.score, pass: e.verdict.pass, committedAt: e.committedAt }] : []));
  const winner = pickWinner(scored);
  if (!winner && sealed.some((e) => e.unjudgeable)) return { action: "wait" };
  return { action: "settle", winner };
}

export const awardBlocker = (sealed: boolean, judged: boolean) => {
  if (!sealed) return "agent has no sealed result";
  if (!judged) return "agent result is not judged yet";
  return null;
};

export const agentName = (address: string) => `agent-${address.slice(2, 18).toLowerCase()}`;
