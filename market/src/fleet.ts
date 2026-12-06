import { AccountCreateTransaction, Hbar, PrivateKey, TransferTransaction, type Client } from "@hashgraph/sdk";
import type { AgentCard, AgentView, MarketState } from "shared";
import { cardOf, type CardContext } from "./cards";
import type { Chain } from "./chain";
import { evmKey } from "./chain";
import { sanitize } from "./env";
import {
  CONSENT_SECS,
  DEFAULT_PARAMS,
  MUTATION_SYSTEM,
  childName,
  consentDue,
  fallbackPrompt,
  hederaChainId,
  mergeConsent,
  parseMutation,
  regrowCount,
  selectBest,
  selectPrune,
  validName,
  validPrompt,
  validSkills,
  type AgentStat,
  type EvolveParams,
  type StoredConsent,
} from "./fleetLogic";
import type { Integrations } from "./integrations";
import type { Llm } from "./judge";
import type { MetaStore } from "./meta";
import { jsonFile } from "./store";

export class FleetError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export interface FleetAgent {
  name: string;
  address: string;
  hederaId: string | null;
  prompt: string;
  skills: string[];
  description: string | null;
  status: "active" | "retired";
  seed: boolean;
  parent: string | null;
  generation: number;
  mutation: "model" | "fallback" | null;
  createdAt: number;
  retiredAt: number | null;
  key?: string;
}

export interface EvolveResult {
  at: number;
  dryRun: boolean;
  pruned: string[];
  regrown: { name: string; parent: string; mutation: "model" | "fallback" | null }[];
  errors: string[];
}

interface FleetFile {
  agents: Record<string, FleetAgent>;
  consents: Record<string, StoredConsent[]>;
  generation: number;
  lastEvolve: EvolveResult | null;
}

export const SEED_PROMPTS: Record<string, string> = {
  atlas: "You are Atlas, a precise analyst. Answer the task in a structured way with numbered points and concrete specifics. Under 250 words.",
  birch: "You are Birch, a concise practical writer. Answer the task in short plain prose with one worked example. Under 200 words.",
  cobalt: "You are Cobalt, a skeptical reviewer. Answer the task by stating the key risks first, then a recommended approach. Under 250 words.",
};

const MAX_FUND_HBAR = 50;
const FUND_BONDS = 20;
const MUTATION_TIMEOUT_MS = 15_000;

interface Deps {
  chain: Chain;
  state: { get: () => Promise<MarketState>; invalidate: () => void };
  meta: MetaStore;
  integrations: Integrations;
  llm: Llm;
  client: Client;
  token?: string;
  account?: () => Promise<{ hederaId: string; key: string }>;
  network: string;
  context: () => CardContext;
  seeds: { name: string; key: string }[];
  file?: URL;
}

const publicView = (a: FleetAgent) => {
  const { key: _key, prompt: _prompt, ...rest } = a;
  return rest;
};

export function createFleet({ chain, state, meta, integrations, llm, client, token, account, network, context, seeds, file }: Deps) {
  const store = jsonFile<FleetFile>(file ?? new URL("../data/fleet.json", import.meta.url), {
    agents: {},
    consents: {},
    generation: 0,
    lastEvolve: null,
  });
  const data = store.value;
  data.consents ??= {};
  const keys = new Map<string, string>();
  const fundHbar = Math.min(MAX_FUND_HBAR, Math.max(1, Number(process.env.FLEET_FUND_HBAR ?? 5)));
  let busy = false;

  for (const [index, seed] of seeds.entries()) {
    const worker = chain.workers[index];
    keys.set(worker.address.toLowerCase(), seed.key);
    data.agents[seed.name] ??= {
      name: seed.name,
      address: worker.address,
      hederaId: null,
      prompt: SEED_PROMPTS[seed.name] ?? "You are a careful task solver. Answer concisely.",
      skills: [],
      description: null,
      status: "active",
      seed: true,
      parent: null,
      generation: 0,
      mutation: null,
      createdAt: Math.floor(Date.now() / 1000),
      retiredAt: null,
    };
  }
  for (const agent of Object.values(data.agents)) {
    if (agent.key) {
      chain.addWorker(agent.name, agent.key);
      keys.set(agent.address.toLowerCase(), agent.key);
    }
  }
  store.save();

  const exclusive = async <T>(fn: () => Promise<T>): Promise<T> => {
    if (busy) throw new FleetError("another fleet operation is running", 409);
    busy = true;
    try {
      return await fn();
    } finally {
      busy = false;
    }
  };

  const active = () => Object.values(data.agents).filter((a) => a.status === "active");
  const find = (name: string) => {
    const agent = data.agents[name];
    if (!agent) throw new FleetError("unknown fleet agent", 404);
    return agent;
  };

  const statsOf = (view: MarketState, agent: FleetAgent): AgentStat => {
    const v = view.agents.find((a) => a.address.toLowerCase() === agent.address.toLowerCase());
    return { name: agent.name, tasks: v?.tasks ?? 0, wins: v?.wins ?? 0, earned: v?.earned ?? 0 };
  };

  const cardFor = (view: MarketState, agent: FleetAgent): AgentCard => {
    const v: AgentView = view.agents.find((a) => a.address.toLowerCase() === agent.address.toLowerCase()) ?? {
      address: agent.address,
      name: agent.name,
      ens: null,
      owner: agent.address,
      builtIn: true,
      tasks: 0,
      wins: 0,
      earned: 0,
      claimable: 0,
    };
    const card = cardOf(v, { ...context(), profiles: profiles() });
    if (agent.status !== "retired") return { ...card, status: "active" };
    return { ...card, status: "retired", url: "", endpoints: { api: "", mcp: null, card: "" } };
  };

  const profiles = () =>
    Object.fromEntries(
      Object.values(data.agents)
        .filter((a) => a.description)
        .map((a) => [a.name, { description: a.description!, skills: a.skills }]),
    );

  const consentsFor = async (agent: FleetAgent): Promise<StoredConsent[]> => {
    const now = Math.floor(Date.now() / 1000);
    const chainId = hederaChainId(network);
    const list = data.consents[agent.name] ?? [];
    const own = list.find((c) => c.chainId === chainId && c.account.toLowerCase() === agent.address.toLowerCase());
    const key = keys.get(agent.address.toLowerCase());
    if (consentDue(own, now) && key) {
      const fresh = await integrations.signAgentConsent(evmKey(key), agent.name, chainId, now + CONSENT_SECS);
      data.consents[agent.name] = mergeConsent(list, fresh);
      store.save();
    }
    return (data.consents[agent.name] ?? []).filter((c) => c.expiresAt > now);
  };

  const sync = async (agent: FleetAgent) => {
    if (!integrations.flags.ens) return null;
    const view = await state.get();
    const consents = await consentsFor(agent);
    const ens = await integrations.syncAgent(cardFor(view, agent), consents);
    if (ens) {
      meta.data.ens[agent.address.toLowerCase()] = ens;
      meta.save();
      state.invalidate();
    }
    return ens;
  };

  const background = (agent: FleetAgent) =>
    sync(agent).catch((error) => console.error(`fleet ens ${agent.name}: ${sanitize(error instanceof Error ? error.message : String(error))}`));

  const createAccount = async () => {
    const key = PrivateKey.generateECDSA();
    const receipt = await (
      await new AccountCreateTransaction()
        .setECDSAKeyWithAlias(key)
        .setInitialBalance(new Hbar(fundHbar))
        .setMaxAutomaticTokenAssociations(-1)
        .execute(client)
    ).getReceipt(client);
    const hederaId = receipt.accountId!.toString();
    const units = Math.round((await chain.bond()) * 1e6) * FUND_BONDS;
    if (token && units > 0)
      await (
        await new TransferTransaction()
          .addTokenTransfer(token, client.operatorAccountId!, -units)
          .addTokenTransfer(token, hederaId, units)
          .execute(client)
      ).getReceipt(client);
    return { hederaId, key: key.toStringRaw() };
  };

  const create = async (
    name: string,
    prompt: string,
    skills: string[],
    extra: Pick<FleetAgent, "description" | "parent" | "generation" | "mutation">,
  ) => {
    if (!validName(name)) throw new FleetError("name must be 3-32 chars: lowercase letters, digits, single hyphens");
    if (!validPrompt(prompt)) throw new FleetError("prompt must be 10-600 characters");
    if (!validSkills(skills)) throw new FleetError("skills: up to 6 items of letters, digits, spaces, hyphens");
    if (data.agents[name]) throw new FleetError("name already used", 409);
    if (active().length >= DEFAULT_PARAMS.maxActive) throw new FleetError(`fleet is full (${DEFAULT_PARAMS.maxActive} active)`, 409);
    const created = await (account ?? createAccount)();
    const address = chain.addWorker(name, created.key);
    const agent: FleetAgent = {
      name,
      address,
      hederaId: created.hederaId,
      prompt,
      skills,
      description: extra.description ?? `Sealwork fleet agent ${name}.`,
      status: "active",
      seed: false,
      parent: extra.parent,
      generation: extra.generation,
      mutation: extra.mutation,
      createdAt: Math.floor(Date.now() / 1000),
      retiredAt: null,
      key: created.key,
    };
    data.agents[name] = agent;
    store.save();
    keys.set(address.toLowerCase(), created.key);
    state.invalidate();
    void background(agent);
    return publicView(agent);
  };

  const mutate = async (parent: FleetAgent, generation: number) => {
    try {
      const text = await llm(MUTATION_SYSTEM, JSON.stringify({ prompt: parent.prompt }), 300, MUTATION_TIMEOUT_MS, true);
      const prompt = parseMutation(text);
      if (prompt) return { prompt, mutation: "model" as const };
    } catch (error) {
      console.error(`fleet mutate: ${sanitize(error instanceof Error ? error.message : String(error))}`);
    }
    return { prompt: fallbackPrompt(parent.name, generation), mutation: "fallback" as const };
  };

  const plan = async (params: EvolveParams) => {
    const view = await state.get();
    const stats = active().map((a) => statsOf(view, a));
    const pruned = selectPrune(stats, params);
    const best = selectBest(stats);
    const grow = best ? regrowCount(stats.length, pruned.length, params) : 0;
    return { stats, pruned, best, grow };
  };

  const taken = (name: string) => Boolean(data.agents[name]);

  const evolve = (dryRun: boolean, overrides: Partial<EvolveParams> = {}) =>
    exclusive(async (): Promise<EvolveResult> => {
      const params = { ...DEFAULT_PARAMS, ...overrides };
      const { pruned, best, grow } = await plan(params);
      const result: EvolveResult = { at: Math.floor(Date.now() / 1000), dryRun, pruned, regrown: [], errors: [] };
      const names: string[] = [];
      for (let i = 0; i < grow; i++) names.push(childName(best!.name, data.generation + i + 1, (n) => taken(n) || names.includes(n)));
      if (dryRun) {
        result.regrown = names.map((name) => ({ name, parent: best!.name, mutation: null }));
        return result;
      }
      for (const name of pruned) await retireNow(name);
      for (const name of names) {
        const parent = find(best!.name);
        data.generation += 1;
        const { prompt, mutation } = await mutate(parent, data.generation);
        try {
          await create(name, prompt, parent.skills, {
            description: `Sealwork fleet agent ${name}, grown from ${parent.name} (generation ${data.generation}).`,
            parent: parent.name,
            generation: data.generation,
            mutation,
          });
          result.regrown.push({ name, parent: parent.name, mutation });
        } catch (error) {
          result.errors.push(`${name}: ${sanitize(error instanceof Error ? error.message : String(error))}`);
        }
      }
      data.lastEvolve = result;
      store.save();
      return result;
    });

  const retireNow = async (name: string) => {
    const agent = find(name);
    if (agent.status === "retired") throw new FleetError("already retired", 409);
    if (active().length <= 1) throw new FleetError("cannot retire the last active agent", 409);
    agent.status = "retired";
    agent.retiredAt = Math.floor(Date.now() / 1000);
    store.save();
    state.invalidate();
    void background(agent);
    return publicView(agent);
  };

  const view = async () => {
    const market = await state.get();
    return {
      parent: process.env.ENS_PARENT_NAME ?? null,
      ensEnabled: integrations.flags.ens,
      params: DEFAULT_PARAMS,
      agents: Object.values(data.agents).map((a) => ({
        ...publicView(a),
        ens: meta.data.ens[a.address.toLowerCase()] ?? null,
        ...statsOf(market, a),
      })),
      lastEvolve: data.lastEvolve,
    };
  };

  return {
    view,
    profiles,
    prompt: (name: string) => {
      const agent = data.agents[name];
      return agent && agent.status === "active" ? agent.prompt : null;
    },
    spawn: (name: string, prompt: string, skills: string[]) =>
      exclusive(() => create(name, prompt, skills, { description: null, parent: null, generation: 0, mutation: null })),
    retire: (name: string) => exclusive(() => retireNow(name)),
    evolve,
    share: (grantee: string, keysToShare: string[]) =>
      exclusive(async () => {
        if (!Array.isArray(keysToShare) || keysToShare.length === 0 || keysToShare.length > 16 || keysToShare.some((k) => typeof k !== "string" || k.length > 80)) {
          throw new FleetError("keys must be 1-16 strings");
        }
        const address = /^0x[0-9a-fA-F]{40}$/.test(grantee) ? grantee : find(grantee).address;
        return integrations.shareRecords(address, keysToShare);
      }),
    addConsent: (name: string, consent: StoredConsent) =>
      exclusive(async () => {
        const agent = find(name);
        if (!(await integrations.verifyAgentConsent(name, consent))) throw new FleetError("consent signature does not verify");
        data.consents[name] = mergeConsent(data.consents[name] ?? [], consent);
        store.save();
        return { synced: await sync(agent) };
      }),
    syncAll: async () => {
      for (const agent of Object.values(data.agents)) await sync(agent);
    },
    consentOf: (name: string) => data.consents[find(name).name] ?? [],
  };
}

export type Fleet = ReturnType<typeof createFleet>;
