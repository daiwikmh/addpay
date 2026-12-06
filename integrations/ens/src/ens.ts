import {
  createPublicClient,
  createWalletClient,
  decodeAbiParameters,
  decodeFunctionResult,
  encodeFunctionData,
  getAddress,
  http,
  labelhash,
  namehash,
  parseAbi,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import {
  GRANTED_DATA_KEYS,
  GRANTED_TEXT_KEYS,
  PAYMENT_KEY,
  REGISTRY_CHAIN_DEFAULT,
  addrConflict,
  agentLabel,
  agentTexts,
  dnsEncode,
  keyResource,
  paymentPreference,
  planWrites,
  resolverAbi,
  type Profile,
} from "./records";
import { consentRecords, type Consent } from "./accounts";
import type { AgentCard } from "../../../packages/shared/src/market";

export const ROLE_REGISTRAR = 1n;
export const ROLE_SET_ADDRESS = 1n;
import { ROLE_SET_DATA, ROLE_SET_TEXT, adminOf, planShare, shareKeyOf, shareSetter } from "./roles";
export { ROLE_SET_DATA, ROLE_SET_TEXT };
export const ALL_ROLES = BigInt(`0x${"1".repeat(64)}`);

export const registryAbi = parseAbi([
  "function getSubregistry(string label) view returns (address)",
  "function getResolver(string label) view returns (address)",
  "function findOwner(string label) view returns (address)",
  "function getExpiry(uint256 anyId) view returns (uint64)",
  "function register(string label, address owner, address registry, address resolver, uint256 roleBitmap, uint64 expiry) returns (uint256)",
  "function setSubregistry(uint256 anyId, address registry)",
  "function setResolver(uint256 anyId, address resolver)",
  "function hasRootRoles(uint256 roleBitmap, address account) view returns (bool)",
  "function grantRootRoles(uint256 roleBitmap, address account) returns (bool)",
  "function initialize((address account, uint256 roleBitmap)[] grants)",
]);

export const factoryAbi = parseAbi([
  "function deployProxy(address implementation, uint256 salt, bytes data) returns (address)",
  "function predictProxyAddress(address deployer, uint256 salt) view returns (address)",
]);

const urAbi = parseAbi([
  "function ROOT_REGISTRY() view returns (address)",
  "function resolve(bytes name, bytes data) view returns (bytes, address)",
]);

export const UNIVERSAL_RESOLVER = sepolia.contracts.ensUniversalResolver.address;

type Wallet = ReturnType<typeof walletFor>;

export function env(key: string): string {
  const v = process.env[key];
  if (!v) throw new Error(`missing env ${key}`);
  return v;
}

export function publicClient() {
  return createPublicClient({ chain: sepolia, transport: http(env("SEPOLIA_RPC_URL")) });
}

export function walletFor(keyVar: string) {
  return createWalletClient({
    account: privateKeyToAccount(env(keyVar) as Hex),
    chain: sepolia,
    transport: http(env("SEPOLIA_RPC_URL")),
  });
}

export function addressOf(keyVar: string): Address {
  return privateKeyToAccount(env(keyVar) as Hex).address;
}

export async function registryOf(name: string): Promise<Address> {
  const pc = publicClient();
  let reg = await pc.readContract({ address: UNIVERSAL_RESOLVER, abi: urAbi, functionName: "ROOT_REGISTRY" });
  for (const label of name.split(".").reverse()) {
    reg = await pc.readContract({ address: reg, abi: registryAbi, functionName: "getSubregistry", args: [label] });
    if (reg === zeroAddress) throw new Error(`no ENSv2 registry for ${name}`);
  }
  return reg;
}

export async function parentContext() {
  const pc = publicClient();
  const parent = env("ENS_PARENT_NAME");
  const [label, ...rest] = parent.split(".");
  const up = await registryOf(rest.join("."));
  const [registry, resolver, expiry] = await Promise.all([
    pc.readContract({ address: up, abi: registryAbi, functionName: "getSubregistry", args: [label] }),
    pc.readContract({ address: up, abi: registryAbi, functionName: "getResolver", args: [label] }),
    pc.readContract({ address: up, abi: registryAbi, functionName: "getExpiry", args: [BigInt(labelhash(label))] }),
  ]);
  if (registry === zeroAddress || resolver === zeroAddress) throw new Error(`${parent} not set up; run scripts/register.ts`);
  return { parent, up, label, registry, resolver, expiry };
}

type Ctx = Awaited<ReturnType<typeof parentContext>>;

function decodeOr<T>(raw: Hex | undefined, functionName: "text" | "data" | "addr", fallback: T): T {
  try {
    return raw ? (decodeFunctionResult({ abi: resolverAbi, functionName, data: raw }) as T) : fallback;
  } catch {
    return fallback;
  }
}

export async function read(name: string, keys: readonly string[], dataKeys: readonly string[]): Promise<Profile> {
  const node = namehash(name);
  const calls = [
    ...keys.map((k) => encodeFunctionData({ abi: resolverAbi, functionName: "text", args: [node, k] })),
    ...dataKeys.map((k) => encodeFunctionData({ abi: resolverAbi, functionName: "data", args: [node, k] })),
    encodeFunctionData({ abi: resolverAbi, functionName: "addr", args: [node] }),
  ];
  const out = await publicClient()
    .readContract({
      address: UNIVERSAL_RESOLVER,
      abi: urAbi,
      functionName: "resolve",
      args: [dnsEncode(name), encodeFunctionData({ abi: resolverAbi, functionName: "multicall", args: [calls] })],
    })
    .then(([res]) => decodeAbiParameters([{ type: "bytes[]" }], res)[0] as readonly Hex[])
    .catch(() => [] as readonly Hex[]);
  const texts = Object.fromEntries(
    keys.map((k, i) => [k, decodeOr(out[i], "text", "")]).filter(([, v]) => v),
  );
  const data = Object.fromEntries(
    dataKeys.map((k, i) => [k, decodeOr<Hex>(out[keys.length + i], "data", "0x")]).filter(([, v]) => v !== "0x"),
  );
  const addr = decodeOr<Address | null>(out[calls.length - 1], "addr", null);
  return { texts, data, addr: addr === zeroAddress ? null : addr };
}

async function send(wallet: Wallet, resolver: Address, calls: Hex[]): Promise<Hex | null> {
  if (calls.length === 0) return null;
  const hash = await wallet.writeContract({ address: resolver, abi: resolverAbi, functionName: "multicall", args: [calls] });
  const receipt = await publicClient().waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`ens tx reverted ${hash}`);
  return hash;
}

async function registerIfMissing(wallet: Wallet, ctx: Ctx, label: string, owner: Address): Promise<Hex | null> {
  const pc = publicClient();
  const existing = await pc.readContract({ address: ctx.registry, abi: registryAbi, functionName: "findOwner", args: [label] });
  if (existing !== zeroAddress) return null;
  const hash = await wallet.writeContract({
    address: ctx.registry,
    abi: registryAbi,
    functionName: "register",
    args: [label, owner, zeroAddress, ctx.resolver, 0n, ctx.expiry],
  });
  await pc.waitForTransactionReceipt({ hash });
  return hash;
}

async function permitted(resolver: Address, account: Address, role: bigint, keys: string[]): Promise<string[]> {
  const results = await publicClient().multicall({
    allowFailure: false,
    contracts: keys.map((k) => ({
      address: resolver,
      abi: resolverAbi,
      functionName: "hasRoles" as const,
      args: [keyResource(k), role, account] as const,
    })),
  });
  return keys.filter((_, i) => results[i]);
}

function paymentData(): Record<string, Hex> {
  const token = process.env.ENS_PAYMENT_TOKEN as Hex | undefined;
  if (!token) return {};
  return { [PAYMENT_KEY]: paymentPreference([{ chainId: Number(process.env.ENS_PAYMENT_CHAIN_ID ?? REGISTRY_CHAIN_DEFAULT), token }]) };
}

export async function syncSealworkAgent(card: AgentCard, consents: Consent[] = []) {
  const agent = walletFor("ENS_AGENT_KEY");
  const ctx = await parentContext();
  const label = agentLabel(card.name);
  const name = `${label}.${ctx.parent}`;
  const address = getAddress(card.address);
  const wanted = agentTexts(card, Number(process.env.ENS_REGISTRY_CHAIN_ID ?? REGISTRY_CHAIN_DEFAULT));
  const wantedData = { ...paymentData(), ...consentRecords(consents) };
  const keys = Object.keys(wanted);
  const dataKeys = Object.keys(wantedData);
  const current = await read(name, keys, dataKeys);
  if (addrConflict(current, address)) {
    console.error(`ens ${name} addr differs from agent address; not writing`);
    return null;
  }
  const account = agent.account.address;
  const [textOk, dataOk] = await Promise.all([
    permitted(ctx.resolver, account, ROLE_SET_TEXT, keys),
    permitted(ctx.resolver, account, ROLE_SET_DATA, dataKeys),
  ]);
  const skipped = [...keys.filter((k) => !textOk.includes(k)), ...dataKeys.filter((k) => !dataOk.includes(k))];
  if (skipped.length) console.error(`ens ${name} no grant for: ${skipped.join(", ")}`);
  const registered = await registerIfMissing(agent, ctx, label, address);
  const calls = planWrites(name, current, {
    texts: Object.fromEntries(textOk.map((k) => [k, wanted[k]])),
    addr: address,
    data: Object.fromEntries(dataOk.map((k) => [k, wantedData[k]])),
  });
  return { name, registered, changed: calls.length, skipped, tx: await send(agent, ctx.resolver, calls) };
}

export async function readProfile(name: string): Promise<Profile> {
  return read(name, GRANTED_TEXT_KEYS, GRANTED_DATA_KEYS);
}

export const RECORD_CHAIN_ID = sepolia.id;

export async function shareRecords(grantee: Address, keys: string[]) {
  const pc = publicClient();
  const ctx = await parentContext();
  const agent = addressOf("ENS_AGENT_KEY");
  const held = async (account: Address, resource: bigint, role: bigint) =>
    pc.readContract({ address: ctx.resolver, abi: resolverAbi, functionName: "hasRoles", args: [resource, role, account] });
  const granted: Record<string, boolean> = {};
  for (const k of keys) {
    const role = shareKeyOf(k).role;
    granted[k] = await held(grantee, keyResource(k), role);
  }
  const adminText = (await held(agent, 0n, adminOf(ROLE_SET_TEXT))) ? adminOf(ROLE_SET_TEXT) : 0n;
  const adminData = (await held(agent, 0n, adminOf(ROLE_SET_DATA))) ? adminOf(ROLE_SET_DATA) : 0n;
  const plan = planShare(keys, granted, adminText | adminData, Boolean(process.env.ENS_OWNER_KEY));
  if (plan.keys.length === 0) return { signer: plan.signer, granted: [] as string[], tx: null };
  if (plan.signer === "none") throw new Error("agent key lacks admin role and ENS_OWNER_KEY is not set");
  const wallet = walletFor(plan.signer === "agent" ? "ENS_AGENT_KEY" : "ENS_OWNER_KEY");
  const calls = plan.keys.map((k) =>
    encodeFunctionData({ abi: resolverAbi, functionName: "grantSetterRoles", args: [shareSetter(ctx.parent, k), grantee] }),
  );
  return { signer: plan.signer, granted: plan.keys.map((k) => k.key), tx: await send(wallet, ctx.resolver, calls) };
}
