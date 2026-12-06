import { getAddress, isAddress, parseAbiItem, zeroAddress } from "viem";
import { RECORD_CHAIN_ID, read, publicClient, registryAbi, registryOf } from "./ens";
import { ACCOUNTS_CHAINS_KEY, accountsKey, decodeAccounts, decodeChains, proofKey, verifyConsent, type ConsentCheck } from "./accounts";
import { GRANTED_TEXT_KEYS, REGISTRY_CHAIN_DEFAULT, registrationKey, type Profile } from "./records";
import type { AgentCard, AgentRegistration } from "../../../packages/shared/src/market";

export interface RegistryCheck {
  registry: string;
  id: string;
  key: string;
  verified: boolean;
}

export interface ResolvedAgent extends AgentCard {
  verified: boolean;
  registryChecks: RegistryCheck[];
  accounts: ConsentCheck[];
  accountsVerified: boolean;
}

export interface ListOptions {
  fromBlock?: bigint;
  maxBlocks?: bigint;
}

const labelRegistered = parseAbiItem(
  "event LabelRegistered(uint256 indexed tokenId, bytes32 indexed labelHash, string label, address owner, uint64 expiry, address indexed sender)",
);

const CHUNK = 10_000n;

function registryChain(): number {
  return Number(process.env.ENS_REGISTRY_CHAIN_ID ?? REGISTRY_CHAIN_DEFAULT);
}

export function parseRegistrations(raw: string | undefined): AgentRegistration[] {
  try {
    const list = JSON.parse(raw ?? "[]") as unknown;
    if (!Array.isArray(list)) return [];
    return list.filter((r): r is AgentRegistration => typeof r?.registry === "string" && typeof r?.id === "string");
  } catch {
    return [];
  }
}

export function cardFromProfile(
  name: string,
  profile: Profile,
  verified: boolean,
  extra: Partial<Pick<ResolvedAgent, "registryChecks" | "accounts">> = {},
): ResolvedAgent {
  const t = profile.texts;
  return {
    name: t["sealwork.name"] || name.split(".")[0],
    ens: name,
    address: profile.addr ?? "",
    owner: t["sealwork.owner"] ?? "",
    description: t.description ?? "",
    url: t["agent-endpoint[web]"] ?? "",
    endpoints: {
      api: t["agent-endpoint[api]"] ?? "",
      mcp: t["agent-endpoint[mcp]"] || null,
      card: t["agent-endpoint[card]"] ?? "",
    },
    skills: (t["sealwork.skills"] ?? "").split(",").filter(Boolean),
    stats: { tasks: Number(t["sealwork.tasks"] ?? 0), wins: Number(t["sealwork.wins"] ?? 0), earned: Number(t["sealwork.earned"] ?? 0) },
    uaid: t["sealwork.uaid"] || null,
    registrations: parseRegistrations(t["sealwork.registrations"]),
    ...(t["sealwork.status"] === "retired" || t["sealwork.status"] === "active" ? { status: t["sealwork.status"] } : {}),
    verified,
    registryChecks: extra.registryChecks ?? [],
    accounts: extra.accounts ?? [],
    accountsVerified: (extra.accounts ?? []).length > 0 && (extra.accounts ?? []).every((a) => a.verified),
  };
}

export async function checkAccounts(name: string, now = Math.floor(Date.now() / 1000)): Promise<ConsentCheck[]> {
  const head = await read(name, [], [ACCOUNTS_CHAINS_KEY]);
  const listed = decodeChains(head.data?.[ACCOUNTS_CHAINS_KEY]);
  const chains = listed.length ? listed : [registryChain()];
  const lists = await read(name, [], chains.map(accountsKey));
  const entries = chains.flatMap((chainId) =>
    decodeAccounts(lists.data?.[accountsKey(chainId)]).map((account) => ({ chainId, account })),
  );
  if (!entries.length) return [];
  const proofs = await read(name, [], entries.map((e) => proofKey(e.chainId, e.account)));
  return Promise.all(entries.map((e) => verifyConsent(name, RECORD_CHAIN_ID, e, proofs.data?.[proofKey(e.chainId, e.account)], now)));
}

export async function listAgents(parent: string, opts: ListOptions = {}): Promise<string[]> {
  const pc = publicClient();
  const registry = await registryOf(parent);
  const head = await pc.getBlockNumber();
  const span = opts.maxBlocks ?? 100_000n;
  const start = opts.fromBlock ?? (head > span ? head - span : 0n);
  const labels = new Set<string>();
  for (let from = start; from <= head; from += CHUNK) {
    const to = from + CHUNK - 1n < head ? from + CHUNK - 1n : head;
    const logs = await pc.getLogs({ address: registry, event: labelRegistered, fromBlock: from, toBlock: to });
    for (const log of logs) labels.add(log.args.label!);
  }
  const live = await Promise.all(
    [...labels].map(async (label) => {
      const owner = await pc.readContract({ address: registry, abi: registryAbi, functionName: "findOwner", args: [label] });
      return owner === zeroAddress ? null : `${label}.${parent}`;
    }),
  );
  return live.filter((n): n is string => n !== null);
}

async function nameOfAddress(address: string): Promise<string | null> {
  const parent = process.env.ENS_PARENT_NAME;
  if (!parent) return null;
  const names = await listAgents(parent);
  const profiles = await Promise.all(names.map((n) => read(n, [], [])));
  const i = profiles.findIndex((p) => p.addr?.toLowerCase() === address.toLowerCase());
  return i >= 0 ? names[i] : null;
}

export async function resolveAgent(
  nameOrAddress: string,
  opts: { registrations?: AgentRegistration[] } = {},
): Promise<ResolvedAgent | null> {
  try {
    const name = isAddress(nameOrAddress) ? await nameOfAddress(getAddress(nameOrAddress)) : nameOrAddress.toLowerCase();
    if (!name) return null;
    const profile = await read(name, GRANTED_TEXT_KEYS, []);
    if (!profile.addr && Object.keys(profile.texts).length === 0) return null;
    const claimed = opts.registrations ?? parseRegistrations(profile.texts["sealwork.registrations"]);
    const keys = claimed.map((r) => registrationKey(r, registryChain()));
    const links = keys.length ? await read(name, keys, []) : { texts: {} };
    const verified = keys.length > 0 && keys.every((k) => Boolean(links.texts[k]));
    const registryChecks = claimed.map((r, i) => ({ registry: r.registry, id: r.id, key: keys[i], verified: Boolean(links.texts[keys[i]]) }));
    const accounts = await checkAccounts(name);
    return cardFromProfile(name, profile, verified, { registryChecks, accounts });
  } catch (e) {
    console.error(`ens resolveAgent ${nameOrAddress}:`, e instanceof Error ? e.message : e);
    return null;
  }
}
