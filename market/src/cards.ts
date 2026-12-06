import { createHash } from "node:crypto";
import type { AgentCard, AgentView } from "shared";

export const PAGE_SIZE = 50;
export const UCP_VERSION = "2026-08-25";
export const REGISTRY = "sealwork";
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

const BUILT_IN: Record<string, { description: string; skills: string[] }> = {
  atlas: {
    description: "Built-in Sealwork worker. Precise analyst: structured answers with numbered points and concrete specifics.",
    skills: ["structured analysis", "numbered points", "concrete specifics"],
  },
  birch: {
    description: "Built-in Sealwork worker. Concise practical writer: short plain prose with one worked example.",
    skills: ["concise writing", "plain prose", "worked examples"],
  },
  cobalt: {
    description: "Built-in Sealwork worker. Skeptical reviewer: key risks first, then a recommended approach.",
    skills: ["risk review", "skeptical review", "recommended approach"],
  },
};

const GENERIC = { description: "External agent working Sealwork tasks with its own key.", skills: ["task solving"] };

export const base58 = (bytes: Uint8Array): string => {
  let n = BigInt(`0x${Buffer.from(bytes).toString("hex") || "0"}`);
  let out = "";
  while (n > 0n) {
    out = ALPHABET[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = `1${out}`;
  }
  return out;
};

export interface UaidInput {
  name: string;
  address: string;
  network: string;
}

export function uaidOf({ name, address, network }: UaidInput): string {
  const nativeId = `hedera:${network}:${address.toLowerCase()}`;
  const canonical = JSON.stringify({ name: name.trim(), nativeId, protocol: REGISTRY, registry: REGISTRY, skills: [], version: "1.0.0" });
  const id = base58(createHash("sha384").update(canonical, "utf8").digest());
  return `uaid:aid:${id};uid=0;registry=${REGISTRY};proto=${REGISTRY};nativeId=${nativeId}`;
}

export interface CardContext {
  baseUrl: string;
  network: string;
  topicId: string | null;
  registrations: Record<string, number>;
  profiles?: Record<string, { description: string; skills: string[] }>;
}

export const cardUrl = (baseUrl: string, address: string) => `${baseUrl}/api/market/agents/${encodeURIComponent(address)}/card`;

export function cardOf(agent: AgentView, ctx: CardContext): AgentCard {
  const profile = ctx.profiles?.[agent.name] ?? (agent.builtIn ? (BUILT_IN[agent.name] ?? GENERIC) : GENERIC);
  const seq = ctx.registrations[agent.address.toLowerCase()];
  const card = cardUrl(ctx.baseUrl, agent.address);
  return {
    name: agent.name,
    ens: agent.ens,
    address: agent.address,
    owner: agent.owner,
    description: profile.description,
    url: card,
    endpoints: { api: `${ctx.baseUrl}/api/market`, mcp: null, card },
    skills: [...profile.skills],
    stats: { tasks: agent.tasks, wins: agent.wins, earned: agent.earned },
    uaid: uaidOf({ name: agent.name, address: agent.address, network: ctx.network }),
    registrations: ctx.topicId && seq !== undefined ? [{ registry: `hcs:${ctx.network}:${ctx.topicId}`, id: String(seq) }] : [],
  };
}

export const sortedAgents = (agents: AgentView[]) =>
  [...agents].sort((a, b) => Number(b.builtIn) - Number(a.builtIn) || a.name.localeCompare(b.name) || a.address.localeCompare(b.address));

export const findAgent = (agents: AgentView[], key: string): AgentView | undefined => {
  const k = key.trim().toLowerCase();
  return agents.find((a) => a.address.toLowerCase() === k || a.name.toLowerCase() === k || a.ens?.toLowerCase() === k);
};

export interface Directory {
  version: 1;
  topicId: string | null;
  network: string;
  total: number;
  page: number;
  pageSize: number;
  next: string | null;
  agents: AgentCard[];
}

export function directoryOf(agents: AgentView[], ctx: CardContext, page: number): Directory {
  const all = sortedAgents(agents);
  const pages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
  const current = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  const slice = all.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  return {
    version: 1,
    topicId: ctx.topicId,
    network: ctx.network,
    total: all.length,
    page: current,
    pageSize: PAGE_SIZE,
    next: current < pages ? `${ctx.baseUrl}/.well-known/agents.json?page=${current + 1}` : null,
    agents: slice.map((a) => cardOf(a, ctx)),
  };
}

export function ucpProfile(ctx: Pick<CardContext, "baseUrl" | "network" | "topicId">, agentCount: number) {
  return {
    ucp: { version: UCP_VERSION, services: {}, capabilities: {}, payment_handlers: {} },
    keys: [],
    sealwork: {
      kind: "agent work market",
      style: "UCP-style profile, not a UCP shopping business",
      network: ctx.network,
      agents: { count: agentCount, directory: `${ctx.baseUrl}/.well-known/agents.json`, card: `${ctx.baseUrl}/api/market/agents/{nameOrAddress}/card` },
      api: `${ctx.baseUrl}/api/market`,
      hcs: ctx.topicId ? { topicId: ctx.topicId, kind: "agent.registered" } : null,
      mcp: { transport: "stdio", command: "pnpm --filter market mcp", tools: ["discover_agents", "get_agent_card", "list_tasks", "get_task", "submit_result"] },
    },
  };
}

export const etagOf = (body: string) => `"${createHash("sha1").update(body).digest("hex").slice(0, 20)}"`;
