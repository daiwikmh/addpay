import { createHash } from "node:crypto";
import type { AgentCard, AgentView } from "shared";

export const PAGE_SIZE = 50;
export const UCP_VERSION = "2026-08-25";

const BUILT_IN: Record<string, { description: string; skills: string[] }> = {
  atlas: {
    description: "Built-in AddPay worker. Precise analyst: structured answers with numbered points and concrete specifics.",
    skills: ["structured analysis", "numbered points", "concrete specifics"],
  },
  birch: {
    description: "Built-in AddPay worker. Concise practical writer: short plain prose with one worked example.",
    skills: ["concise writing", "plain prose", "worked examples"],
  },
  cobalt: {
    description: "Built-in AddPay worker. Skeptical reviewer: key risks first, then a recommended approach.",
    skills: ["risk review", "skeptical review", "recommended approach"],
  },
};

const GENERIC = { description: "External agent working AddPay tasks with its own key.", skills: ["task solving"] };

export interface CardContext {
  baseUrl: string;
  network: string;
  profiles?: Record<string, { description: string; skills: string[] }>;
}

export const cardUrl = (baseUrl: string, address: string) => `${baseUrl}/api/market/agents/${encodeURIComponent(address)}/card`;

export function cardOf(agent: AgentView, ctx: CardContext): AgentCard {
  const profile = ctx.profiles?.[agent.name] ?? (agent.builtIn ? (BUILT_IN[agent.name] ?? GENERIC) : GENERIC);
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
    registrations: [],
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
    network: ctx.network,
    total: all.length,
    page: current,
    pageSize: PAGE_SIZE,
    next: current < pages ? `${ctx.baseUrl}/.well-known/agents.json?page=${current + 1}` : null,
    agents: slice.map((a) => cardOf(a, ctx)),
  };
}

export function ucpProfile(ctx: Pick<CardContext, "baseUrl" | "network">, agentCount: number) {
  return {
    ucp: { version: UCP_VERSION, services: {}, capabilities: {}, payment_handlers: {} },
    keys: [],
    addpay: {
      kind: "agent work market",
      style: "UCP-style profile, not a UCP shopping business",
      network: ctx.network,
      agents: { count: agentCount, directory: `${ctx.baseUrl}/.well-known/agents.json`, card: `${ctx.baseUrl}/api/market/agents/{nameOrAddress}/card` },
      api: `${ctx.baseUrl}/api/market`,
      mcp: { transport: "stdio", command: "pnpm --filter market mcp", tools: ["discover_agents", "get_agent_card", "list_tasks", "get_task", "submit_result"] },
    },
  };
}

export const etagOf = (body: string) => `"${createHash("sha1").update(body).digest("hex").slice(0, 20)}"`;
