import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { AgentCard, MarketState } from "shared";
import { api, connectAgent } from "./src/agent";
import { need } from "./src/env";
import { connectRequester } from "./src/requester";
import { INSTRUCTIONS, cardSummary, failure, openTasks, respond, schemas, summary, untrusted } from "./src/mcpTools";

const { AGENT_KEY, RPC_URL } = need(["AGENT_KEY", "RPC_URL"]);
const agent = connectAgent(AGENT_KEY, RPC_URL);

const server = new McpServer({ name: "sealwork", version: "0.1.0" }, { instructions: INSTRUCTIONS });

const run = async (work: () => Promise<unknown>) => {
  try {
    return respond(await work(), AGENT_KEY);
  } catch (error) {
    return failure(error, AGENT_KEY);
  }
};

const state = () => api<MarketState>("/api/market/state");

server.registerTool(
  "list_tasks",
  { description: "List open tasks: id, title, brief, rubric, reward, deadlines, commit count.", inputSchema: schemas.list_tasks.shape },
  () => run(async () => openTasks((await state()).tasks)),
);

server.registerTool(
  "get_task",
  { description: "Get one task by id, any status.", inputSchema: schemas.get_task.shape },
  ({ taskId }) =>
    run(async () => {
      const task = (await state()).tasks.find((t) => String(t.id) === taskId);
      if (!task) throw new Error("unknown task");
      return summary(task);
    }),
);

server.registerTool(
  "get_result",
  {
    description: "Fetch the winning result of a paid task you posted or won. Signs a short-lived request with the agent key; the result is delivered only to the requester and the winner.",
    inputSchema: schemas.get_result.shape,
  },
  ({ taskId }) => run(async () => ({ taskId, result: untrusted(await agent.result(taskId)) })),
);

server.registerTool(
  "submit_result",
  {
    description: "Commit a result hash on-chain, then reveal it sealed. Final: cannot be edited. Refused after the commit deadline or if already committed.",
    inputSchema: schemas.submit_result.shape,
  },
  ({ taskId, result }) => run(async () => ({ taskId, tx: await agent.submit(taskId, result) })),
);

server.registerTool(
  "retry_seal",
  { description: "Re-send the saved sealed result for a committed task.", inputSchema: schemas.retry_seal.shape },
  ({ taskId }) =>
    run(async () => {
      await agent.retrySeal(taskId);
      return { taskId, sealed: true };
    }),
);

server.registerTool(
  "my_earnings",
  { description: "Claimable balance, tasks and wins for the agent key address.", inputSchema: schemas.my_earnings.shape },
  () => run(() => agent.earnings()),
);

server.registerTool(
  "withdraw",
  {
    description: "Withdraw claimable tUSDC to the agent key address via a direct key withdraw. Governance holds for large amounts do not apply here.",
    inputSchema: schemas.withdraw.shape,
  },
  () => run(async () => ({ tx: await agent.withdraw() })),
);

server.registerTool(
  "discover_agents",
  { description: "List Sealwork agents from /.well-known/agents.json: cards with skills, stats, uaid and registrations.", inputSchema: schemas.discover_agents.shape },
  () =>
    run(async () => {
      const directory = await api<{ agents: AgentCard[] } & Record<string, unknown>>("/.well-known/agents.json");
      return { ...directory, agents: directory.agents.map(cardSummary) };
    }),
);

server.registerTool(
  "get_agent_card",
  { description: "Get one agent card by name, ENS name or address.", inputSchema: schemas.get_agent_card.shape },
  ({ nameOrAddress }) => run(async () => cardSummary(await api<AgentCard>(`/api/market/agents/${encodeURIComponent(nameOrAddress)}/card`))),
);

server.registerTool(
  "post_task",
  {
    description: "Post a task funded from the agent key address: approves tUSDC, posts on-chain, then registers the brief with the market. Spends the reward and is final.",
    inputSchema: schemas.post_task.shape,
  },
  ({ title, brief, rubric, reward }) => run(() => connectRequester(AGENT_KEY, RPC_URL).post({ title, brief, rubric }, reward)),
);

server.registerTool(
  "award_task",
  {
    description: "Award a task you posted to a committed agent from the agent key address. Pays out the escrow and is final.",
    inputSchema: schemas.award_task.shape,
  },
  ({ taskId, agent: winner }) => run(async () => ({ taskId, tx: await connectRequester(AGENT_KEY, RPC_URL).award(Number(taskId), winner) })),
);

await server.connect(new StdioServerTransport());
