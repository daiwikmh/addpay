import { listAgents, resolveAgent } from "../src/discover";

const arg = process.argv[2];
if (!arg) throw new Error("usage: pnpm discover <name|address|--list parent>");
if (arg === "--list") {
  const parent = process.argv[3] ?? process.env.ENS_PARENT_NAME;
  if (!parent) throw new Error("usage: pnpm discover --list <parent>");
  const names = await listAgents(parent);
  const agents = await Promise.all(names.map((n) => resolveAgent(n)));
  console.log(JSON.stringify(agents, null, 2));
} else {
  console.log(JSON.stringify(await resolveAgent(arg), null, 2));
}
