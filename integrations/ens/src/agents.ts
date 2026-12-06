import type { Hex } from "viem";
import { RECORD_CHAIN_ID, syncSealworkAgent } from "./ens";
import { encodeProof, signConsent, verifyConsent, type Consent } from "./accounts";
import { agentLabel, cardOf, type SealworkAgent } from "./records";
import type { AgentCard } from "../../../packages/shared/src/market";

export { resolveAgent, listAgents } from "./discover";
export { shareRecords } from "./ens";
export type { Consent } from "./accounts";

export function enabledEns(): boolean {
  return Boolean(process.env.SEPOLIA_RPC_URL && process.env.ENS_PARENT_NAME && process.env.ENS_AGENT_KEY);
}

export const ensNameFor = (agentName: string): string => `${agentLabel(agentName)}.${process.env.ENS_PARENT_NAME}`;

export const signAgentConsent = (privateKey: Hex, agentName: string, chainId: number, expiresAt: number): Promise<Consent> =>
  signConsent(privateKey, ensNameFor(agentName), RECORD_CHAIN_ID, { chainId, expiresAt });

export async function verifyAgentConsent(agentName: string, c: Consent): Promise<boolean> {
  const check = await verifyConsent(ensNameFor(agentName), RECORD_CHAIN_ID, c, encodeProof(c.expiresAt, c.signature), Math.floor(Date.now() / 1000));
  return check.verified;
}

export async function syncAgent(agent: AgentCard | SealworkAgent, consents: Consent[] = []): Promise<string | null> {
  try {
    const synced = await syncSealworkAgent(cardOf(agent), consents);
    return synced ? synced.name : null;
  } catch (e) {
    console.error(`ens syncAgent ${agent.name}:`, e instanceof Error ? e.message : e);
    return null;
  }
}
