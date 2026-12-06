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
