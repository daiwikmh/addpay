import type { Chain } from "./chain";
import type { Integrations, Routed } from "./integrations";

export function createWithdrawGuard(heldAgents: () => string[]) {
  const busy = new Set<string>();
  return {
    heldFor: (agent: string) => heldAgents().some((a) => a.toLowerCase() === agent.toLowerCase()),
    acquire: (agent: string) => {
      const key = agent.toLowerCase();
      if (busy.has(key)) return false;
      busy.add(key);
      return true;
    },
    release: (agent: string) => {
      busy.delete(agent.toLowerCase());
    },
  };
}

export type WithdrawGuard = ReturnType<typeof createWithdrawGuard>;

export interface Payout {
  tx: string;
  amount: number;
  routed: Routed | null;
}

export async function payout(
  chain: Pick<Chain, "withdraw" | "withdrawTo">,
  integrations: Pick<Integrations, "desk" | "route">,
  agent: string,
): Promise<Payout> {
  if (!integrations.desk) {
    const { hash, amount } = await chain.withdraw(agent);
    return { tx: hash, amount, routed: null };
  }
  const { hash, amount } = await chain.withdrawTo(agent, integrations.desk);
  try {
    return { tx: hash, amount, routed: await integrations.route(agent, amount) };
  } catch {
    return { tx: hash, amount, routed: { status: "rejected", txId: null, url: null, reason: "routing failed; funds are in the payout desk" } };
  }
}
