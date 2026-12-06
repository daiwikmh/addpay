import { Wallet } from "ethers";
import type { LedgerView, MarketState } from "shared";
import { evmKey, type Chain } from "./chain";
import { sanitize, type MarketDeployments } from "./env";
import { controlledSet, createBook, isExternal, viewOf, type Book } from "./ledger";
import type { MetaStore } from "./meta";

const SYNC_MS = 30_000;
const GAS_LOOKUPS = 5;

export interface Usage {
  promptTokens: number;
  completionTokens: number;
}

interface Deps {
  ids: MarketDeployments;
  chain: Chain;
  meta: MetaStore;
  network: string;
  explorer: string;
  state: () => Promise<MarketState>;
  book?: Book;
}

const price = (name: string) => (process.env[name] ? Number(process.env[name]) : null);

export const inferenceEntry = (agent: string, usage: Usage, priceIn: number | null, priceOut: number | null) => {
  const priced = priceIn !== null && priceOut !== null && Number.isFinite(priceIn) && Number.isFinite(priceOut);
  const amount = priced ? (usage.promptTokens * priceIn + usage.completionTokens * priceOut) / 1e6 : 0;
  const tokens = `${usage.promptTokens} in / ${usage.completionTokens} out tokens`;
  return {
    agent,
    amount: Math.round(amount * 1e8) / 1e8,
    unit: "USD",
    note: priced ? `estimated, paid off-chain by the operator; ${tokens}` : `unpriced, paid off-chain by the operator; ${tokens}`,
  };
};

export const keyAddresses = (environment: NodeJS.ProcessEnv) => {
  const found: string[] = [];
  for (const [name, value] of Object.entries(environment)) {
    if (!value || !/KEYS?$/.test(name)) continue;
    for (const part of value.split(",")) {
      try {
        found.push(new Wallet(evmKey(part.trim())).address);
      } catch {
        continue;
      }
    }
  }
  return found;
};

export function createEconomy({ ids, chain, meta, network, explorer, state, book = createBook() }: Deps) {
  const priceIn = price("INFERENCE_PRICE_IN_PER_M");
  const priceOut = price("INFERENCE_PRICE_OUT_PER_M");
  const controlled = controlledSet([ids.operator, ids.requester, ids.arbiter, ...ids.workers.map((w) => w.address), chain.requester, ...keyAddresses(process.env)]);
  const nameOf = (address: string) => chain.workers.find((w) => w.address.toLowerCase() === address.toLowerCase())?.name;
  const trackWorkers = () => chain.workers.forEach((w) => controlled.add(w.address.toLowerCase()));

  const syncBooks = async () => {
    const view = await state();
    for (const task of view.tasks) {
      if (task.status !== "Paid" || !task.winner || task.payout === null || !chain.holds(task.winner)) continue;
      const agent = nameOf(task.winner);
      if (!agent) continue;
      book.record({
        id: `revenue:escrow:${task.id}:${agent}`,
        agent,
        kind: "revenue",
        source: "escrow",
        amount: task.payout,
        unit: "tUSDC",
        counterparty: task.requester,
        external: isExternal(task.requester, controlled),
        tx: task.settleTx,
        note: `task ${task.id} payout${task.byArbiter ? " by arbiter" : " by requester"}`,
      });
    }
    let lookups = 0;
    for (const [key, hash] of Object.entries(meta.data.commitTx)) {
      const agent = nameOf(key.split(":")[1]);
      if (!agent || book.has(`cost:gas:${hash}`) || lookups >= GAS_LOOKUPS) continue;
      lookups++;
      const cost = await chain.gasCost(hash).catch(() => null);
      if (cost === null) continue;
      book.record({
        id: `cost:gas:${hash}`,
        agent,
        kind: "cost",
        source: "gas",
        amount: cost,
        unit: "ETH",
        counterparty: null,
        external: true,
        tx: hash,
        note: "commit gas from the transaction receipt",
      });
    }
  };

  let promptOf: (name: string) => string | null = () => null;
  let syncing = false;
  const sync = async () => {
    if (syncing) return;
    syncing = true;
    trackWorkers();
    try {
      await syncBooks();
    } catch (error) {
      console.error(`ledger sync: ${sanitize(error instanceof Error ? error.message : String(error))}`);
    } finally {
      syncing = false;
    }
  };

  return {
    book,
    controlled,
    start: () => {
      setInterval(() => void sync(), SYNC_MS).unref();
      void sync();
    },
    bindPrompts: (resolver: (name: string) => string | null) => {
      promptOf = resolver;
    },
    usage: (system: string, usage: Usage) => {
      const agent = chain.workers.find((w) => promptOf(w.name) === system)?.name;
      if (!agent) return;
      const entry = inferenceEntry(agent, usage, priceIn, priceOut);
      book.record({ ...entry, id: `inference:${agent}:${crypto.randomUUID()}`, kind: "cost", source: "inference", counterparty: null, external: false, tx: null });
    },
    view: (): LedgerView => ({
      ...viewOf({ entries: book.all(), network, explorer, agents: chain.workers.map((w) => w.name) }),
      settings: { inferencePriced: priceIn !== null && priceOut !== null },
    }),
    syncNow: sync,
  };
}

export type Economy = ReturnType<typeof createEconomy>;
