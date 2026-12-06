import { encodeFunctionData, labelhash, zeroAddress, type Address, type Hex } from "viem";
import { addressOf, parentContext, publicClient, registryAbi } from "../src/ens";
import { ROLE_SET_TEXT, adminOf } from "../src/roles";
import { COIN_ETH, GRANTED_DATA_KEYS, GRANTED_TEXT_KEYS, dnsEncode, resolverAbi } from "../src/records";

const pc = publicClient();
const agent = addressOf("ENS_AGENT_KEY");
const ctx = await parentContext();
const dns = dnsEncode(ctx.parent);
const id = BigInt(labelhash(ctx.label));

const text = (key: string) => encodeFunctionData({ abi: resolverAbi, functionName: "setText", args: [dns, key, "x"] });
const data = (key: string) => encodeFunctionData({ abi: resolverAbi, functionName: "setData", args: [dns, key, "0x01"] });
const addr = (coin: bigint) => encodeFunctionData({ abi: resolverAbi, functionName: "setAddress", args: [dns, coin, agent] });

const agentAdmin = await pc.readContract({ address: ctx.resolver, abi: resolverAbi, functionName: "hasRoles", args: [0n, adminOf(ROLE_SET_TEXT), agent] });
const grantee = process.env.ENS_SHARE_GRANTEE as Address | undefined;
const sharedKeys = (process.env.ENS_SHARE_KEYS ?? "addpay.skills").split(",");
const stranger: Address = "0x000000000000000000000000000000000000dEaD";
const unshared = GRANTED_TEXT_KEYS.find((k) => !sharedKeys.includes(k))!;

const checks: { check: string; to: Address; call: Hex; allowed: boolean; from?: Address }[] = [
  ...GRANTED_TEXT_KEYS.map((k) => ({ check: `setText ${k}`, to: ctx.resolver, call: text(k), allowed: true })),
  ...GRANTED_DATA_KEYS.map((k) => ({ check: `setData ${k}`, to: ctx.resolver, call: data(k), allowed: true })),
  { check: "setAddress coin 60", to: ctx.resolver, call: addr(COIN_ETH), allowed: true },
  { check: "setText url", to: ctx.resolver, call: text("url"), allowed: false },
  { check: "setText avatar", to: ctx.resolver, call: text("avatar"), allowed: false },
  { check: "setData accounts[84532] proof", to: ctx.resolver, call: data("accounts[84532][0x0000000000000000000000000000000000000001]"), allowed: true },
  { check: "setData any key (root role)", to: ctx.resolver, call: data("other"), allowed: true },
  { check: "setAddress coin 0", to: ctx.resolver, call: addr(0n), allowed: false },
  {
    check: "resolver.grantSetterRoles",
    to: ctx.resolver,
    call: encodeFunctionData({ abi: resolverAbi, functionName: "grantSetterRoles", args: [text("url"), agent] }),
    allowed: agentAdmin,
  },
  ...(grantee
    ? [
        ...sharedKeys.map((k) => ({ check: `grantee setText ${k}`, to: ctx.resolver, call: text(k), allowed: true, from: grantee })),
        { check: `grantee setText ${unshared}`, to: ctx.resolver, call: text(unshared), allowed: false, from: grantee },
        { check: "grantee setText url", to: ctx.resolver, call: text("url"), allowed: false, from: grantee },
        ...sharedKeys.map((k) => ({ check: `stranger setText ${k}`, to: ctx.resolver, call: text(k), allowed: false, from: stranger })),
      ]
    : []),
  {
    check: "registry.setResolver",
    to: ctx.up,
    call: encodeFunctionData({ abi: registryAbi, functionName: "setResolver", args: [id, zeroAddress] }),
    allowed: false,
  },
  {
    check: "registry.setSubregistry",
    to: ctx.up,
    call: encodeFunctionData({ abi: registryAbi, functionName: "setSubregistry", args: [id, zeroAddress] }),
    allowed: false,
  },
];

async function succeeds(to: Address, call: Hex, from: Address): Promise<boolean> {
  try {
    await pc.call({ account: from, to, data: call });
    return true;
  } catch {
    return false;
  }
}

const rows = await Promise.all(
  checks.map(async (c) => {
    const actual = await succeeds(c.to, c.call, c.from ?? agent);
    return { check: c.check, expected: c.allowed ? "allowed" : "reverts", actual: actual ? "allowed" : "reverts", ok: actual === c.allowed };
  }),
);
console.table(rows);
console.log(JSON.stringify({ parent: ctx.parent, agent, agentCanShare: agentAdmin, grantee: grantee ?? null, resolver: ctx.resolver, pass: rows.every((r) => r.ok) }));
if (!rows.every((r) => r.ok)) process.exit(1);
