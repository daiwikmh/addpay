import { concat, encodeFunctionData, keccak256, parseAbi, stringToBytes, toBytes, toHex, type Address, type Hex } from "viem";
import type { AgentCard, AgentRegistration } from "../../../packages/shared/src/market";

export const SEALWORK_KEYS = [
  "sealwork.owner",
  "sealwork.tasks",
  "sealwork.wins",
  "sealwork.earned",
  "sealwork.name",
  "sealwork.skills",
  "sealwork.uaid",
  "sealwork.registrations",
  "sealwork.status",
] as const;

export const ENDPOINT_PROTOCOLS = ["web", "mcp", "api", "card"] as const;

export const PAYMENT_KEY = "payment-preference";

export const GRANTED_TEXT_KEYS = [
  "description",
  "agent-context",
  ...ENDPOINT_PROTOCOLS.map((p) => `agent-endpoint[${p}]`),
  ...SEALWORK_KEYS,
] as const;

export const GRANTED_DATA_KEYS = [PAYMENT_KEY, "accounts-chains"] as const;

export const REGISTRY_CHAIN_DEFAULT = 296;

export const COIN_ETH = 60n;

export const resolverAbi = parseAbi([
  "function setText(bytes name, string key, string value)",
  "function setAddress(bytes name, uint256 coinType, bytes addressBytes)",
  "function setData(bytes name, string key, bytes value)",
  "function multicall(bytes[] calls) returns (bytes[])",
  "function grantSetterRoles(bytes setter, address account) returns (bool)",
  "function grantRootRoles(uint256 roleBitmap, address account) returns (bool)",
  "function hasRoles(uint256 resource, uint256 roleBitmap, address account) view returns (bool)",
  "function initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls)",
  "function text(bytes32 node, string key) view returns (string)",
  "function data(bytes32 node, string key) view returns (bytes)",
  "function addr(bytes32 node) view returns (address)",
]);

export type Texts = Record<string, string>;

export interface Profile {
  texts: Texts;
  addr?: Address | null;
  data?: Record<string, Hex>;
}

export interface SealworkAgent {
  address: string;
  name: string;
  owner: string;
  tasks: number;
  wins: number;
  earned: number;
}

export interface PaymentAsset {
  chainId: number;
  token?: Hex;
}

export function dnsEncode(name: string): Hex {
  const labels = name.split(".").map((l) => {
    const b = stringToBytes(l);
    if (b.length === 0 || b.length > 255) throw new Error(`bad label in ${name}`);
    return concat([new Uint8Array([b.length]), b]);
  });
  return toHex(concat([...labels, new Uint8Array([0])]));
}

export function agentLabel(name: string): string {
  const label = name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 63);
  if (!label) throw new Error(`bad agent name ${name}`);
  return label;
}

export function keyResource(key: string): bigint {
  return BigInt(keccak256(stringToBytes(key)));
}

export function erc7930(chainId: number, address: Hex = "0x"): Hex {
  const ref = toBytes(chainId);
  const target = toBytes(address);
  return toHex(concat([toBytes("0x00010000"), new Uint8Array([ref.length]), ref, new Uint8Array([target.length]), target]));
}

export function paymentPreference(assets: PaymentAsset[]): Hex {
  return toHex(concat(assets.map((a) => toBytes(erc7930(a.chainId, a.token)))));
}

export function registryId(registry: string, chainId = REGISTRY_CHAIN_DEFAULT): Hex {
  const caip = /^eip155:(\d+):(0x[0-9a-fA-F]{40})$/.exec(registry);
  if (caip) return erc7930(Number(caip[1]), caip[2] as Hex);
  if (/^0x[0-9a-fA-F]{40}$/.test(registry)) return erc7930(chainId, registry as Hex);
  if (/^0x[0-9a-fA-F]+$/.test(registry)) return registry.toLowerCase() as Hex;
  throw new Error(`bad registry ${registry}`);
}

export function registrationKey(r: AgentRegistration, chainId = REGISTRY_CHAIN_DEFAULT): string {
  if (!r.id || /[[\]]/.test(r.id)) throw new Error(`bad agent id ${r.id}`);
  return `agent-registration[${registryId(r.registry, chainId)}][${r.id}]`;
}

function registrationEntry(r: AgentRegistration, registryChain: number): [string, string][] {
  try {
    return [[registrationKey(r, registryChain), "1"]];
  } catch {
    return [];
  }
}

export function sealworkTexts(a: AgentCard): Record<string, string | null> {
  return {
    "sealwork.owner": a.owner,
    "sealwork.tasks": String(a.stats.tasks),
    "sealwork.wins": String(a.stats.wins),
    "sealwork.earned": String(a.stats.earned),
    "sealwork.name": a.name,
    "sealwork.skills": a.skills.join(","),
    "sealwork.uaid": a.uaid,
    "sealwork.registrations": a.registrations.length ? JSON.stringify(a.registrations) : null,
    "sealwork.status": a.status ?? null,
  };
}

export function agentContext(a: AgentCard): string {
  const endpoints = [
    ["Web", a.url],
    ["MCP", a.endpoints.mcp],
    ["API", a.endpoints.api],
    ["Card", a.endpoints.card],
  ].filter(([, v]) => v);
  return [
    `# ${a.name}`,
    a.description,
    ...endpoints.map(([k, v]) => `- ${k}: ${v}`),
    ...(a.skills.length ? [`- Skills: ${a.skills.join(", ")}`] : []),
    `- Owner: ${a.owner}`,
  ].join("\n");
}

export function agentTexts(a: AgentCard, registryChain = REGISTRY_CHAIN_DEFAULT): Texts {
  const endpoints: Record<string, string | null> = { web: a.url, mcp: a.endpoints.mcp, api: a.endpoints.api, card: a.endpoints.card };
  const all: Record<string, string | null> = {
    description: a.description,
    "agent-context": a.description ? agentContext(a) : null,
    ...Object.fromEntries(ENDPOINT_PROTOCOLS.map((p) => [`agent-endpoint[${p}]`, endpoints[p]])),
    ...sealworkTexts(a),
    ...Object.fromEntries(a.registrations.flatMap((r) => registrationEntry(r, registryChain))),
  };
  const kept = Object.entries(all).filter((e): e is [string, string] => Boolean(e[1]));
  if (a.status !== "retired") return Object.fromEntries(kept);
  const cleared = ["agent-context", ...ENDPOINT_PROTOCOLS.map((p) => `agent-endpoint[${p}]`)].map((k) => [k, ""]);
  return { ...Object.fromEntries(kept), ...Object.fromEntries(cleared) };
}

export function cardOf(a: SealworkAgent | AgentCard): AgentCard {
  if ("stats" in a) return a;
  return {
    name: a.name,
    ens: null,
    address: a.address,
    owner: a.owner,
    description: "",
    url: "",
    endpoints: { api: "", mcp: null, card: "" },
    skills: [],
    stats: { tasks: a.tasks, wins: a.wins, earned: a.earned },
    uaid: null,
    registrations: [],
  };
}

export function planWrites(name: string, current: Profile, desired: Profile): Hex[] {
  const dns = dnsEncode(name);
  const texts = Object.entries(desired.texts)
    .filter(([k, v]) => (current.texts[k] ?? "") !== v)
    .map(([k, v]) => encodeFunctionData({ abi: resolverAbi, functionName: "setText", args: [dns, k, v] }));
  const addr =
    desired.addr && desired.addr.toLowerCase() !== (current.addr ?? "").toLowerCase()
      ? [encodeFunctionData({ abi: resolverAbi, functionName: "setAddress", args: [dns, COIN_ETH, desired.addr] })]
      : [];
  const data = Object.entries(desired.data ?? {})
    .filter(([k, v]) => (current.data?.[k] ?? "0x").toLowerCase() !== v.toLowerCase())
    .map(([k, v]) => encodeFunctionData({ abi: resolverAbi, functionName: "setData", args: [dns, k, v] }));
  return [...texts, ...addr, ...data];
}

export function addrConflict(current: Profile, address: string): boolean {
  return Boolean(current.addr) && current.addr!.toLowerCase() !== address.toLowerCase();
}
