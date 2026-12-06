import { encodeAbiParameters, encodeFunctionData, getAddress, keccak256, labelhash, pad, stringToHex, toHex, type Address, type Hex } from "viem";
import {
  ALL_ROLES,
  ROLE_REGISTRAR,
  ROLE_SET_ADDRESS,
  ROLE_SET_DATA,
  ROLE_SET_TEXT,
  addressOf,
  env,
  factoryAbi,
  publicClient,
  registryAbi,
  registryOf,
  walletFor,
} from "../src/ens";
import {
  COIN_ETH,
  GRANTED_DATA_KEYS,
  GRANTED_TEXT_KEYS,
  REGISTRY_CHAIN_DEFAULT,
  dnsEncode,
  keyResource,
  registrationKey,
  resolverAbi,
} from "../src/records";
import { adminOf } from "../src/roles";

const pc = publicClient();
const owner = walletFor("ENS_OWNER_KEY");
const me = owner.account.address;
const agent = addressOf("ENS_AGENT_KEY");
const parent = env("ENS_PARENT_NAME");
const [label, ...rest] = parent.split(".");
const factory = env("ENS_VERIFIABLE_FACTORY") as Address;

async function tx(p: Promise<Hex>) {
  const hash = await p;
  await pc.waitForTransactionReceipt({ hash });
  console.log("tx", hash);
}

function salt(kind: string, n: bigint) {
  return BigInt(keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "address" }, { type: "uint256" }], [keccak256(stringToHex(kind)), me, n])));
}

async function deploy(impl: Address, s: bigint, init: Hex): Promise<Address> {
  const at = await pc.readContract({ address: factory, abi: factoryAbi, functionName: "predictProxyAddress", args: [me, s] });
  if (await pc.getCode({ address: at })) return at;
  await tx(owner.writeContract({ address: factory, abi: factoryAbi, functionName: "deployProxy", args: [impl, s, init] }));
  return at;
}

const up = await registryOf(rest.join("."));
const holder = await pc.readContract({ address: up, abi: registryAbi, functionName: "findOwner", args: [label] });
if (holder === "0x0000000000000000000000000000000000000000" || getAddress(holder) !== me) {
  throw new Error(`${parent} must be registered on Sepolia ENSv2 to the ENS_OWNER_KEY address first`);
}

const resolver = await deploy(
  env("ENS_RESOLVER_IMPL") as Address,
  salt("OwnedResolver", 0n),
  encodeFunctionData({ abi: resolverAbi, functionName: "initialize", args: [[{ account: me, roleBitmap: ALL_ROLES }], []] }),
);
const registry = await deploy(
  env("ENS_USER_REGISTRY_IMPL") as Address,
  salt("UserRegistry", BigInt(labelhash(label))),
  encodeFunctionData({
    abi: registryAbi,
    functionName: "initialize",
    args: [[{ account: me, roleBitmap: ALL_ROLES }, { account: agent, roleBitmap: ROLE_REGISTRAR }]],
  }),
);
console.log("resolver", resolver, "subregistry", registry);

if (!(await pc.readContract({ address: registry, abi: registryAbi, functionName: "hasRootRoles", args: [ROLE_REGISTRAR, agent] }))) {
  await tx(owner.writeContract({ address: registry, abi: registryAbi, functionName: "grantRootRoles", args: [ROLE_REGISTRAR, agent] }));
}

const id = BigInt(labelhash(label));
if ((await pc.readContract({ address: up, abi: registryAbi, functionName: "getSubregistry", args: [label] })) !== registry) {
  await tx(owner.writeContract({ address: up, abi: registryAbi, functionName: "setSubregistry", args: [id, registry] }));
}
if ((await pc.readContract({ address: up, abi: registryAbi, functionName: "getResolver", args: [label] })) !== resolver) {
  await tx(owner.writeContract({ address: up, abi: registryAbi, functionName: "setResolver", args: [id, resolver] }));
}

const dns = dnsEncode(parent);
const shareAdmin = process.argv.includes("--agent-share-admin");
const registrationKeys = process.argv.slice(2).filter((a) => !a.startsWith("--")).map((arg) => {
  const [registry, id] = arg.split("/");
  return registrationKey({ registry, id }, Number(process.env.ENS_REGISTRY_CHAIN_ID ?? REGISTRY_CHAIN_DEFAULT));
});
const setters = [
  ...[...GRANTED_TEXT_KEYS, ...registrationKeys].map((k) => ({
    resource: keyResource(k),
    role: ROLE_SET_TEXT,
    setter: encodeFunctionData({ abi: resolverAbi, functionName: "setText", args: [dns, k, ""] }),
  })),
  ...GRANTED_DATA_KEYS.map((k) => ({
    resource: keyResource(k),
    role: ROLE_SET_DATA,
    setter: encodeFunctionData({ abi: resolverAbi, functionName: "setData", args: [dns, k, "0x"] }),
  })),
  {
    resource: BigInt(keccak256(pad(toHex(COIN_ETH)))),
    role: ROLE_SET_ADDRESS,
    setter: encodeFunctionData({ abi: resolverAbi, functionName: "setAddress", args: [dns, COIN_ETH, "0x"] }),
  },
];
const missing: Hex[] = [];
for (const s of setters) {
  const ok = await pc.readContract({ address: resolver, abi: resolverAbi, functionName: "hasRoles", args: [s.resource, s.role, agent] });
  if (!ok) missing.push(encodeFunctionData({ abi: resolverAbi, functionName: "grantSetterRoles", args: [s.setter, agent] }));
}
if (missing.length) {
  await tx(owner.writeContract({ address: resolver, abi: resolverAbi, functionName: "multicall", args: [missing] }));
}

const rootRoles = [ROLE_SET_DATA, ...(shareAdmin ? [adminOf(ROLE_SET_TEXT)] : [])];
for (const role of rootRoles) {
  const ok = await pc.readContract({ address: resolver, abi: resolverAbi, functionName: "hasRoles", args: [0n, role, agent] });
  if (!ok) await tx(owner.writeContract({ address: resolver, abi: resolverAbi, functionName: "grantRootRoles", args: [role, agent] }));
}
