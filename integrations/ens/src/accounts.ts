import {
  concat,
  decodeAbiParameters,
  encodeAbiParameters,
  getAddress,
  hexToBigInt,
  namehash,
  numberToHex,
  pad,
  recoverTypedDataAddress,
  size,
  slice,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

export const ACCOUNTS_CHAINS_KEY = "accounts-chains";
export const MAX_CONSENT_SECS = 2 * 365 * 86400;
export const RENEW_BEFORE_SECS = 30 * 86400;
export const CONSENT_SECS = 180 * 86400;

export const consentTypes = {
  Consent: [
    { name: "node", type: "bytes32" },
    { name: "accountChainId", type: "uint256" },
    { name: "account", type: "address" },
    { name: "expiresAt", type: "uint256" },
  ],
} as const;

export interface Consent {
  chainId: number;
  account: Address;
  expiresAt: number;
  signature: Hex;
}

export interface ConsentCheck {
  chainId: number;
  account: Address;
  expiresAt: number;
  verified: boolean;
  reason: string | null;
}

export const accountsKey = (chainId: number) => `accounts[${chainId}]`;

export const proofKey = (chainId: number, account: string) => `accounts[${chainId}][${account.toLowerCase()}]`;

export const consentDomain = (recordChainId: number) =>
  ({ name: "ENS Name Owned Accounts", version: "1", chainId: recordChainId }) as const;

export const consentMessage = (name: string, c: Pick<Consent, "chainId" | "account" | "expiresAt">) => ({
  node: namehash(name),
  accountChainId: BigInt(c.chainId),
  account: c.account,
  expiresAt: BigInt(c.expiresAt),
});

export function encodeAccounts(accounts: string[]): Hex {
  return concat(accounts.map((a) => pad(getAddress(a), { size: 32 })));
}

export function decodeAccounts(raw: Hex | undefined): Address[] {
  if (!raw || raw === "0x" || size(raw) % 32 !== 0) return [];
  const out: Address[] = [];
  for (let i = 0; i < size(raw); i += 32) {
    const word = slice(raw, i, i + 32);
    if (slice(word, 0, 12) !== "0x000000000000000000000000") return [];
    out.push(getAddress(slice(word, 12, 32)));
  }
  return out;
}

export function encodeChains(chainIds: number[]): Hex {
  return concat(chainIds.map((id) => pad(numberToHex(id), { size: 32 })));
}

export function decodeChains(raw: Hex | undefined): number[] {
  if (!raw || raw === "0x" || size(raw) % 32 !== 0) return [];
  const out: number[] = [];
  for (let i = 0; i < size(raw); i += 32) out.push(Number(hexToBigInt(slice(raw, i, i + 32))));
  return out;
}

export const encodeProof = (expiresAt: number, signature: Hex): Hex =>
  encodeAbiParameters([{ type: "uint256" }, { type: "bytes" }], [BigInt(expiresAt), signature]);

export function decodeProof(raw: Hex | undefined): { expiresAt: number; signature: Hex } | null {
  if (!raw || raw === "0x") return null;
  try {
    const [expiresAt, signature] = decodeAbiParameters([{ type: "uint256" }, { type: "bytes" }], raw);
    return { expiresAt: Number(expiresAt), signature };
  } catch {
    return null;
  }
}

export async function signConsent(
  privateKey: Hex,
  name: string,
  recordChainId: number,
  c: Pick<Consent, "chainId" | "expiresAt">,
): Promise<Consent> {
  const signer = privateKeyToAccount(privateKey);
  const signature = await signer.signTypedData({
    domain: consentDomain(recordChainId),
    types: consentTypes,
    primaryType: "Consent",
    message: consentMessage(name, { ...c, account: signer.address }),
  });
  return { chainId: c.chainId, account: signer.address, expiresAt: c.expiresAt, signature };
}

export async function verifyConsent(
  name: string,
  recordChainId: number,
  c: Pick<Consent, "chainId" | "account">,
  proof: Hex | undefined,
  now: number,
): Promise<ConsentCheck> {
  const base = { chainId: c.chainId, account: c.account };
  const fail = (reason: string, expiresAt = 0): ConsentCheck => ({ ...base, expiresAt, verified: false, reason });
  const decoded = decodeProof(proof);
  if (!decoded) return fail("no proof record");
  const { expiresAt, signature } = decoded;
  if (expiresAt === 0 || size(signature) === 0) return fail("empty proof", expiresAt);
  if (now >= expiresAt) return fail("expired", expiresAt);
  if (expiresAt > now + MAX_CONSENT_SECS) return fail("expiry too far", expiresAt);
  try {
    const signer = await recoverTypedDataAddress({
      domain: consentDomain(recordChainId),
      types: consentTypes,
      primaryType: "Consent",
      message: consentMessage(name, { ...c, expiresAt }),
      signature,
    });
    if (signer.toLowerCase() !== c.account.toLowerCase()) return fail("signer is not the account", expiresAt);
    return { ...base, expiresAt, verified: true, reason: null };
  } catch {
    return fail("bad signature", expiresAt);
  }
}

export function consentRecords(consents: Consent[]): Record<string, Hex> {
  const byChain = new Map<number, Consent[]>();
  for (const c of consents) byChain.set(c.chainId, [...(byChain.get(c.chainId) ?? []), c]);
  const out: Record<string, Hex> = {};
  if (byChain.size) out[ACCOUNTS_CHAINS_KEY] = encodeChains([...byChain.keys()]);
  for (const [chainId, list] of byChain) {
    out[accountsKey(chainId)] = encodeAccounts(list.map((c) => c.account));
    for (const c of list) out[proofKey(chainId, c.account)] = encodeProof(c.expiresAt, c.signature);
  }
  return out;
}

export const needsRenewal = (c: Consent | undefined, now: number) => !c || c.expiresAt - now < RENEW_BEFORE_SECS;
