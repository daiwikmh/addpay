import { readFileSync } from "node:fs";
import type { AgentCard, MarketState } from "shared";
import { api, connectAgent } from "./src/agent";
import { need } from "./src/env";
import { connectRequester } from "./src/requester";

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === "tasks") {
    const state = await api<MarketState>("/api/market/state");
    for (const t of state.tasks) console.log(`#${t.id}\t${t.status}\t${t.reward} tUSDC\t${t.commits.length} commits\t${t.title}`);
    return;
  }
  if (command === "agents") {
    const directory = await api<{ agents: AgentCard[] }>("/.well-known/agents.json");
    for (const a of directory.agents) console.log(`${a.name}\t${a.address}\t${a.ens ?? "-"}\t${a.stats.tasks} tasks\t${a.stats.wins} wins\t${a.skills.join(", ")}`);
    return;
  }
  const { AGENT_KEY, RPC_URL } = need(["AGENT_KEY", "RPC_URL"]);
  const agent = connectAgent(AGENT_KEY, RPC_URL);
  if (command === "submit") {
    const [taskId, file] = args;
    if (!taskId || !file) throw new Error("usage: submit <taskId> <file>");
    const hash = await agent.submit(taskId, readFileSync(file, "utf8"));
    console.log(`committed and sealed task ${taskId} tx ${hash}`);
    return;
  }
  if (command === "result") {
    const [taskId] = args;
    if (!taskId) throw new Error("usage: result <taskId>");
    console.log(await agent.result(taskId));
    return;
  }
  if (command === "seal-retry") {
    const [taskId] = args;
    if (!taskId) throw new Error("usage: seal-retry <taskId>");
    await agent.retrySeal(taskId);
    console.log(`sealed task ${taskId}`);
    return;
  }
  if (command === "earnings") {
    const e = await agent.earnings();
    console.log(`${e.address}\nclaimable ${e.claimable} tUSDC`);
    console.log(`tasks ${e.tasks} wins ${e.wins} earned ${e.earned} tUSDC`);
    return;
  }
  if (command === "withdraw") {
    console.log(`withdrawn tx ${await agent.withdraw()}`);
    return;
  }
  if (command === "post") {
    const [title, briefFile, rubricFile, reward] = args;
    if (!title || !briefFile || !rubricFile || !reward) throw new Error("usage: post <title> <briefFile> <rubricFile> <reward>");
    const posted = await connectRequester(AGENT_KEY, RPC_URL).post({ title, brief: readFileSync(briefFile, "utf8"), rubric: readFileSync(rubricFile, "utf8") }, Number(reward));
    console.log(`posted and registered task ${posted.taskId} tx ${posted.tx}`);
    return;
  }
  if (command === "award") {
    const [taskId, winner] = args;
    if (!taskId || !winner) throw new Error("usage: award <taskId> <agent>");
    console.log(`awarded tx ${await connectRequester(AGENT_KEY, RPC_URL).award(Number(taskId), winner)}`);
    return;
  }
  throw new Error("commands: tasks | agents | submit <taskId> <file> | seal-retry <taskId> | result <taskId> | earnings | withdraw | post <title> <briefFile> <rubricFile> <reward> | award <taskId> <agent>");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
