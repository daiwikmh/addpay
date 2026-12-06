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
  payoutDesk: () => { chainId: number; desk: string; usdc: string };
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

export const deskFor = (desk: { chainId: number; desk: string; usdc: string }, market: { chainId: number; token: string }) =>
  desk.chainId === market.chainId && desk.usdc.toLowerCase() === market.token.toLowerCase() ? desk.desk : null;

export async function createIntegrations(market: { chainId: number; token: string }) {
  const ens = await load<EnsModule>("ens", "agents.ts");
  const blox = await load<BloxModule>("bloxchain", "payouts.ts");
  const ensOn = ens !== null && on(ens.enabledEns);
  const desk = blox !== null && on(blox.enabledBlox) ? deskFor(blox.payoutDesk(), market) : null;
  if (blox !== null && on(blox.enabledBlox) && !desk) console.error("bloxchain off: payout desk is not on the market chain and token");
  const bloxOn = desk !== null;
  return {
    flags: { ens: ensOn, bloxchain: bloxOn },
    desk,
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
