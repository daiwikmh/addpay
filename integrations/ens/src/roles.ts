import { encodeFunctionData, type Hex } from "viem";
import { GRANTED_DATA_KEYS, GRANTED_TEXT_KEYS, dnsEncode, resolverAbi } from "./records";

export const ADMIN_SHIFT = 128n;
export const ROLE_SET_TEXT = 1n << 4n;
export const ROLE_SET_DATA = 1n << 24n;

export const adminOf = (roles: bigint) => roles << ADMIN_SHIFT;

export const holds = (bitmap: bigint, roles: bigint) => (bitmap & roles) === roles;

export const canGrant = (heldBitmap: bigint, roles: bigint) => holds(heldBitmap, adminOf(roles));

export type ShareKind = "text" | "data";

export interface ShareKey {
  key: string;
  kind: ShareKind;
  role: bigint;
}

export function shareKeyOf(key: string): ShareKey {
  if ((GRANTED_TEXT_KEYS as readonly string[]).includes(key)) return { key, kind: "text", role: ROLE_SET_TEXT };
  if ((GRANTED_DATA_KEYS as readonly string[]).includes(key)) return { key, kind: "data", role: ROLE_SET_DATA };
  throw new Error(`key not shareable: ${key}`);
}

export function shareSetter(parent: string, k: ShareKey): Hex {
  const dns = dnsEncode(parent);
  return k.kind === "text"
    ? encodeFunctionData({ abi: resolverAbi, functionName: "setText", args: [dns, k.key, ""] })
    : encodeFunctionData({ abi: resolverAbi, functionName: "setData", args: [dns, k.key, "0x"] });
}

export interface SharePlan {
  signer: "agent" | "owner" | "none";
  keys: ShareKey[];
}

export function planShare(keys: string[], granted: Record<string, boolean>, agentAdmin: bigint, ownerAvailable: boolean): SharePlan {
  const wanted = [...new Set(keys)].map(shareKeyOf).filter((k) => !granted[k.key]);
  if (wanted.length === 0) return { signer: "none", keys: [] };
  const agentOk = wanted.every((k) => canGrant(agentAdmin, k.role));
  return { signer: agentOk ? "agent" : ownerAvailable ? "owner" : "none", keys: wanted };
}
