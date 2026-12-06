import type { AgentBooks, LedgerEntry, LedgerEntryView, LedgerView, UnitTotals } from "shared";
import { jsonFile } from "./store";

export const RULES = [
  "Revenue counts as external only when the paying account is not controlled by the operator.",
  "Controlled accounts: server-held requester, arbiter, treasury, workers, operator and any key in market/.env.",
  "Internal revenue is listed separately and is excluded from the headline.",
  "Gas cost is gasUsed times effectiveGasPrice from the receipt, in ETH; the L1 data fee is not included.",
  "Inference cost is estimated from token usage and paid off-chain by the operator.",
  "Unpriced inference is booked as zero until INFERENCE_PRICE_IN_PER_M and INFERENCE_PRICE_OUT_PER_M are set.",
  "Units are never netted against each other.",
  "Entries are keyed by id; replays and restarts never double count.",
];

export const controlledSet = (accounts: string[]) => new Set(accounts.filter(Boolean).map((a) => a.toLowerCase()));

export const isExternal = (counterparty: string | null, controlled: Set<string>) =>
  counterparty !== null && counterparty !== "" && !controlled.has(counterparty.toLowerCase());

const round = (value: number) => Math.round(value * 1e8) / 1e8;

const add = (totals: UnitTotals, unit: string, amount: number) => {
  totals[unit] = round((totals[unit] ?? 0) + amount);
};

export function totalsOf(entries: LedgerEntry[]) {
  const revenueExternal: UnitTotals = {};
  const revenueInternal: UnitTotals = {};
  const costs: UnitTotals = {};
  const costsByType: Record<string, UnitTotals> = {};
  for (const e of entries) {
    if (e.kind === "revenue") add(e.external ? revenueExternal : revenueInternal, e.unit, e.amount);
    else {
      add(costs, e.unit, e.amount);
      add((costsByType[e.source] ??= {}), e.unit, e.amount);
    }
  }
  const net: UnitTotals = {};
  for (const unit of new Set([...Object.keys(revenueExternal), ...Object.keys(costs)])) net[unit] = round((revenueExternal[unit] ?? 0) - (costs[unit] ?? 0));
  return { revenueExternal, revenueInternal, costs, costsByType, net };
}

export const txUrl = (explorer: string, tx: string | null) => (explorer && tx && /^0x[0-9a-fA-F]{64}$/.test(tx) ? `${explorer}/tx/${tx}` : null);

export type NewEntry = Omit<LedgerEntry, "at"> & { at?: string };

export function createBook(file = new URL("../data/ledger.json", import.meta.url), now = () => new Date().toISOString()) {
  const store = jsonFile<{ entries: Record<string, LedgerEntry> }>(file, { entries: {} });
  const entries = store.value.entries;
  return {
    has: (id: string) => id in entries,
    all: () => Object.values(entries),
    record: (input: NewEntry): boolean => {
      if (input.id in entries) return false;
      entries[input.id] = { ...input, at: input.at ?? now() };
      store.save();
      return true;
    },
  };
}

export type Book = ReturnType<typeof createBook>;

export interface ViewInput {
  entries: LedgerEntry[];
  network: string;
  explorer: string;
  agents: string[];
  limit?: number;
}

export function viewOf({ entries, network, explorer, agents, limit = 200 }: ViewInput): Omit<LedgerView, "settings"> {
  const sorted = entries.map((e, i) => ({ e, i })).sort((a, b) => (b.e.at < a.e.at ? -1 : b.e.at > a.e.at ? 1 : b.i - a.i)).map(({ e }) => e);
  const names = new Set([...agents, ...entries.map((e) => e.agent)]);
  const books: AgentBooks[] = [...names].map((agent) => {
    const t = totalsOf(entries.filter((e) => e.agent === agent));
    return { agent, revenueExternal: t.revenueExternal, revenueInternal: t.revenueInternal, costs: t.costs, net: t.net };
  });
  const views: LedgerEntryView[] = sorted.slice(0, limit).map((e) => ({ ...e, txUrl: txUrl(explorer, e.tx) }));
  return { network, explorer, headline: totalsOf(entries), agents: books, entries: views, rules: RULES };
}
