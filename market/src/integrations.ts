import type { AgentCard } from "shared";

export interface AgentRecord {
  address: string;
  name: string;
  owner: string;
  tasks: number;
  wins: number;
  earned: number;
}

export interface Routed {
  status: "paid" | "held" | "rejected";
  txId: string | null;
  url: string | null;
  reason: string;
}

export interface EnsConsent {
  chainId: number;
  account: string;
  expiresAt: number;
  signature: string;
}

interface EnsModule {
  syncAgent: (agent: AgentRecord | AgentCard, consents?: EnsConsent[]) => Promise<string | null>;
  signAgentConsent: (privateKey: string, agentName: string, chainId: number, expiresAt: number) => Promise<EnsConsent>;
  verifyAgentConsent: (agentName: string, consent: EnsConsent) => Promise<boolean>;
  shareRecords: (grantee: string, keys: string[]) => Promise<{ signer: string; granted: string[]; tx: string | null }>;
  ensNameFor: (agentName: string) => string;
  resolveAgent: (nameOrAddress: string) => Promise<(AgentCard & { verified: boolean }) | null>;
  enabledEns: () => boolean;
}

interface BloxModule {
  routeWithdrawal: (agent: string, amount: number) => Promise<Routed>;
  approveHeld: (id: string) => Promise<string>;
  cancelHeld: (id: string) => Promise<void>;
  restoreHeld?: (ids: string[]) => void;
  enabledBlox: () => boolean;
}

const load = async <T>(track: string, file: string): Promise<T | null> => {
  try {
    return (await import(new URL(`../../integrations/${track}/src/${file}`, import.meta.url).href)) as T;
  } catch {
    return null;
  }
};

const on = (check: (() => boolean) | undefined) => {
  try {
    return check?.() === true;
  } catch {
    return false;
  }
};

export async function createIntegrations() {
  const ens = await load<EnsModule>("ens", "agents.ts");
  const blox = await load<BloxModule>("bloxchain", "payouts.ts");
  const ensOn = ens !== null && on(ens.enabledEns);
  const bloxOn = blox !== null && on(blox.enabledBlox);
  return {
    flags: { ens: ensOn, bloxchain: bloxOn },
    syncAgent: async (agent: AgentRecord | AgentCard, consents?: EnsConsent[]): Promise<string | null> => (ensOn ? ens!.syncAgent(agent, consents) : null),
    signAgentConsent: async (privateKey: string, agentName: string, chainId: number, expiresAt: number) => {
      if (!ensOn) throw new Error("ens off");
      return ens!.signAgentConsent(privateKey, agentName, chainId, expiresAt);
    },
    verifyAgentConsent: async (agentName: string, consent: EnsConsent) => (ensOn ? ens!.verifyAgentConsent(agentName, consent) : false),
    shareRecords: async (grantee: string, keys: string[]) => {
      if (!ensOn) throw new Error("ens off");
      return ens!.shareRecords(grantee, keys);
    },
    ensNameFor: (agentName: string) => (ensOn ? ens!.ensNameFor(agentName) : null),
    resolveAgent: async (nameOrAddress: string) => (ensOn ? ens!.resolveAgent(nameOrAddress) : null),
    route: async (agent: string, amount: number): Promise<Routed | null> => (bloxOn ? blox!.routeWithdrawal(agent, amount) : null),
    restoreHeld: (ids: string[]) => {
      if (bloxOn) blox!.restoreHeld?.(ids);
    },
    approveHeld: async (id: string) => {
      if (!bloxOn) throw new Error("bloxchain off");
      return blox!.approveHeld(id);
    },
    cancelHeld: async (id: string) => {
      if (!bloxOn) throw new Error("bloxchain off");
      return blox!.cancelHeld(id);
    },
  };
}

export type Integrations = Awaited<ReturnType<typeof createIntegrations>>;
