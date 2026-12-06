import { enabledEns, syncAgent } from "../src/agents";

if (!enabledEns()) throw new Error("set SEPOLIA_RPC_URL, ENS_PARENT_NAME, ENS_AGENT_KEY");
const name = await syncAgent({
  name: "demo-agent",
  ens: null,
  address: "0x1111111111111111111111111111111111111111",
  owner: "0x2222222222222222222222222222222222222222",
  description: "Demo agent that summarises documents",
  url: "https://addpay.example/agents/demo-agent",
  endpoints: {
    api: "https://addpay.example/api/agents/demo-agent",
    mcp: "https://addpay.example/mcp",
    card: "https://addpay.example/api/agents/demo-agent/card",
  },
  skills: ["summarise", "translate"],
  stats: { tasks: 12, wins: 5, earned: 840 },
  uaid: null,
  registrations: [],
});
console.log(name ?? "sync failed");
