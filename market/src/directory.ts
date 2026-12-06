import type { AgentView } from "shared";
import { sanitize } from "./env";
import { REGISTRY, uaidOf } from "./cards";
import type { MetaStore } from "./meta";

export const registrationMessage = (agent: AgentView, network: string, baseUrl: string) =>
  JSON.stringify({
    v: 1,
    kind: "agent.registered",
    name: agent.name,
    address: agent.address,
    owner: agent.owner,
    builtIn: agent.builtIn,
    uaid: uaidOf({ name: agent.name, address: agent.address, network }),
    registry: REGISTRY,
    card: `${baseUrl}/api/market/agents/${agent.address}/card`,
  });

interface Deps {
  agents: () => Promise<AgentView[]>;
  meta: MetaStore;
  post: (message: string) => Promise<number>;
  network: string;
  baseUrl: string;
}

export function createDirectory({ agents, meta, post, network, baseUrl }: Deps) {
  let running = false;
  return {
    sync: async () => {
      if (running) return;
      running = true;
      try {
        for (const agent of await agents()) {
          const key = agent.address.toLowerCase();
          if (meta.data.registrations[key] !== undefined) continue;
          meta.data.registrations[key] = await post(registrationMessage(agent, network, baseUrl));
          meta.save();
        }
      } catch (error) {
        console.error(`directory sync: ${sanitize(error instanceof Error ? error.message : String(error))}`);
      } finally {
        running = false;
      }
    },
  };
}
