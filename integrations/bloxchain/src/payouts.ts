import { existsSync, readFileSync } from "node:fs";
import { isAddress, type Address } from "viem";
import { chain, client, deploymentsPath, txLink, wallet } from "./env.ts";
import { RejectedOnChain, approve, cancel, proposeWithdrawal, type Governed } from "./governed.ts";
import { toUnits, withdrawalVerdict } from "./rules.ts";

export type Routed = { status: "paid" | "held" | "rejected"; txId: string | null; url: string | null; reason: string };

const held = new Set<string>();

export function restoreHeld(ids: string[]): void {
  for (const id of ids) held.add(id);
}

export const isHeld = (id: string): boolean => held.has(id);

export function enabledBlox(): boolean {
  return Boolean(
    process.env.BLOX_AGENT_KEY && process.env.BLOX_RISK_OFFICER_KEY && process.env.BLOX_BROADCASTER_KEY && existsSync(deploymentsPath),
  );
}

const deployment = () => JSON.parse(readFileSync(deploymentsPath, "utf8"));

export function payoutDesk(): { chainId: number; desk: string; usdc: string } {
  const d = deployment();
  return { chainId: d.chainId, desk: d.desk, usdc: d.usdc };
}

function governed(): Governed {
  const d = deployment();
  return {
    client,
    chain,
    account: d.account,
    desk: d.desk,
    agent: wallet("BLOX_AGENT_KEY"),
    riskOfficer: wallet("BLOX_RISK_OFFICER_KEY"),
    broadcaster: wallet("BLOX_BROADCASTER_KEY"),
  };
}

export async function routeWithdrawal(agent: string, amount: number): Promise<Routed> {
  const units = toUnits(amount);
  if (!isAddress(agent, { strict: false })) return { status: "rejected", txId: null, url: null, reason: "invalid address" };
  if (withdrawalVerdict(units) === "rejected") return { status: "rejected", txId: null, url: null, reason: "invalid amount" };
  try {
    const out = await proposeWithdrawal(governed(), agent.toLowerCase() as Address, units);
    const url = txLink(out.hash);
    if (out.status === "held") {
      held.add(String(out.txId));
      return { status: "held", txId: String(out.txId), url, reason: "above 500 tUSDC, held for the owner" };
    }
    return { status: "paid", txId: String(out.txId), url, reason: "within 500 tUSDC" };
  } catch (e) {
    if (!(e instanceof RejectedOnChain)) throw e;
    return { status: "rejected", txId: null, url: txLink(e.hash), reason: "rejected on-chain" };
  }
}

export async function approveHeld(id: string): Promise<string> {
  if (!held.has(id)) throw new Error(`no held withdrawal ${id}`);
  const out = await approve(governed(), BigInt(id));
  held.delete(id);
  return txLink(out.hash);
}

export async function cancelHeld(id: string): Promise<void> {
  if (!held.has(id)) throw new Error(`no held withdrawal ${id}`);
  await cancel(governed(), BigInt(id));
  held.delete(id);
}
