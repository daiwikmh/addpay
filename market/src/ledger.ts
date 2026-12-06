import type { AgentBooks, DegradeLevel, LedgerEntry, LedgerEntryView, LedgerView, UnitTotals } from "shared";
import { MAX_BYTES } from "./hcs";

export const ENTRY_KIND = "ledger.entry";
export const STATUS_KIND = "ledger.status";
export const HIDDEN_KINDS = new Set(["agent.registered", ENTRY_KIND, STATUS_KIND]);

export const RULES = [
  "Revenue counts as external only when the paying account is not controlled by the operator.",
  "Controlled accounts: server-held requester, arbiter, treasury, workers, operator and any key in market/.env.",
  "Internal revenue is listed separately and is excluded from the headline.",
  "Inference cost is estimated from token usage and paid off-chain by the operator.",
  "Unpriced inference is booked as zero until INFERENCE_PRICE_IN_PER_M and INFERENCE_PRICE_OUT_PER_M are set.",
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

export const txUrl = (network: string, tx: string | null) => {
  if (!tx) return null;
  const base = `https://hashscan.io/${network}/transaction/`;
  const id = /^(\d+\.\d+\.\d+)@(\d+)\.(\d+)$/.exec(tx);
  if (id) return `${base}${id[1]}-${id[2]}-${id[3]}`;
  return /^(0x)?[0-9a-fA-F]{64,96}$/.test(tx) || /^\d+\.\d+\.\d+-\d+-\d+$/.test(tx) ? `${base}${tx}` : null;
};

export const messageUrl = (network: string, topicId: string, seq: number | null) =>
  seq === null ? null : `https://hashscan.io/${network}/topic/${topicId}/message/${seq}`;

export function entryMessage(entry: Omit<LedgerEntry, "seq">): string {
  let note = entry.note;
  const build = () => JSON.stringify({ v: 1, ...entry, kind: ENTRY_KIND, entryKind: entry.kind, note });
  let text = build();
  while (Buffer.byteLength(text) > MAX_BYTES && note.length > 0) {
    note = note.slice(0, Math.max(0, note.length - 20));
    text = build();
  }
  if (Buffer.byteLength(text) > MAX_BYTES) throw new Error("ledger entry exceeds HCS message size");
  return text;
}

export const statusMessage = (agent: string, level: DegradeLevel, balance: number | null, at: string) =>
  JSON.stringify({ v: 1, kind: STATUS_KIND, agent, level, balance, unit: "HBAR", at });

const KINDS = new Set(["revenue", "cost"]);

export function parseEntry(raw: unknown, seq: number): LedgerEntry | null {
  const e = raw as Record<string, unknown> | null;
  if (!e || e.kind !== ENTRY_KIND) return null;
  if (typeof e.id !== "string" || typeof e.agent !== "string" || typeof e.unit !== "string") return null;
  if (typeof e.amount !== "number" || !Number.isFinite(e.amount) || e.amount < 0) return null;
  if (typeof e.entryKind !== "string" || !KINDS.has(e.entryKind)) return null;
  return {
    id: e.id,
    agent: e.agent,
    kind: e.entryKind as LedgerEntry["kind"],
    source: e.source as LedgerEntry["source"],
    amount: e.amount,
    unit: e.unit,
    counterparty: typeof e.counterparty === "string" ? e.counterparty : null,
    external: e.external === true,
    tx: typeof e.tx === "string" ? e.tx : null,
    at: typeof e.at === "string" ? e.at : "",
    seq,
    note: typeof e.note === "string" ? e.note : "",
  };
}

export type NewEntry = Omit<LedgerEntry, "seq" | "at"> & { at?: string };

interface Deps {
  post: (message: string) => Promise<number>;
  now?: () => string;
}

export function createBook({ post, now = () => new Date().toISOString() }: Deps) {
  const entries = new Map<string, LedgerEntry>();
  const pending = new Map<string, Omit<LedgerEntry, "seq">>();
  const levels = new Map<string, DegradeLevel>();

  const send = async (entry: Omit<LedgerEntry, "seq">) => {
    try {
      const seq = await post(entryMessage(entry));
      entries.set(entry.id, { ...entry, seq });
      pending.delete(entry.id);
    } catch {
      pending.set(entry.id, entry);
    }
  };

  return {
    has: (id: string) => entries.has(id),
    all: () => [...entries.values()],
    pendingCount: () => pending.size,
    load: (list: LedgerEntry[]) => {
      for (const e of list) if (!entries.has(e.id)) entries.set(e.id, e);
    },
    loadLevel: (agent: string, level: DegradeLevel) => levels.set(agent, level),
    level: (agent: string): DegradeLevel => levels.get(agent) ?? "normal",
    setLevel: (agent: string, level: DegradeLevel) => levels.set(agent, level),
    record: async (input: NewEntry): Promise<boolean> => {
      if (entries.has(input.id) || pending.has(input.id)) return false;
      const entry = { ...input, at: input.at ?? now() };
      entries.set(entry.id, { ...entry, seq: null });
      await send(entry);
      return true;
    },
    flush: async () => {
      for (const entry of [...pending.values()]) await send(entry);
    },
  };
}

export type Book = ReturnType<typeof createBook>;

export interface ViewInput {
  entries: LedgerEntry[];
  network: string;
  topicId: string;
  agents: { agent: string; accountId: string | null; level: DegradeLevel; balanceHbar: number | null }[];
  limit?: number;
}

export function viewOf({ entries, network, topicId, agents, limit = 200 }: ViewInput): Omit<LedgerView, "settings"> {
  const sorted = [...entries].sort((a, b) => (b.at < a.at ? -1 : b.at > a.at ? 1 : (b.seq ?? 0) - (a.seq ?? 0)));
  const names = new Set([...agents.map((a) => a.agent), ...entries.map((e) => e.agent)]);
  const books: AgentBooks[] = [...names].map((name) => {
    const t = totalsOf(entries.filter((e) => e.agent === name));
    const info = agents.find((a) => a.agent === name);
    return {
      agent: name,
      accountId: info?.accountId ?? null,
      revenueExternal: t.revenueExternal,
      revenueInternal: t.revenueInternal,
      costs: t.costs,
      net: t.net,
      level: info?.level ?? "normal",
      balanceHbar: info?.balanceHbar ?? null,
    };
  });
  const views: LedgerEntryView[] = sorted.slice(0, limit).map((e) => ({
    ...e,
    txUrl: txUrl(network, e.tx),
    messageUrl: messageUrl(network, topicId, e.seq),
  }));
  return {
    topicId,
    topicUrl: `https://hashscan.io/${network}/topic/${topicId}`,
    network,
    headline: totalsOf(entries),
    agents: books,
    entries: views,
    rules: RULES,
  };
}
