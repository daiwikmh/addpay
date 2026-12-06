import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeFunctionData, type Hex } from "viem";
import {
  GRANTED_TEXT_KEYS,
  SEALWORK_KEYS,
  addrConflict,
  agentLabel,
  agentTexts,
  cardOf,
  dnsEncode,
  erc7930,
  paymentPreference,
  planWrites,
  registrationKey,
  registryId,
  resolverAbi,
  sealworkTexts,
} from "../src/records";
import { cardFromProfile, parseRegistrations } from "../src/discover";
import type { AgentCard } from "../../../packages/shared/src/market";

const host: Hex = "0x1111111111111111111111111111111111111111";
const card: AgentCard = {
  name: "alpha",
  ens: null,
  address: host,
  owner: host,
  description: "Summarises documents",
  url: "https://x.example/agents/alpha",
  endpoints: { api: "https://x.example/api", mcp: "https://x.example/mcp", card: "https://x.example/card" },
  skills: ["summarise", "translate"],
  stats: { tasks: 12, wins: 5, earned: 840 },
  uaid: "uaid:aid:abc",
  registrations: [{ registry: "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432", id: "167" }],
  status: "active",
};
const name = "alpha.sealwork.eth";
const decode = (calls: Hex[]) => calls.map((data) => decodeFunctionData({ abi: resolverAbi, data }));

test("dnsEncode matches wire format", () => {
  assert.equal(dnsEncode(name), "0x05616c706861087365616c776f726b0365746800");
});

test("erc7930 matches ENSIP-25 and ENSIP-31 vectors", () => {
  assert.equal(erc7930(1, "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"), "0x00010000010114a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48");
  assert.equal(erc7930(8453, "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"), "0x0001000002210514833589fcd6edb6e08f4c7c32d4f71b54bda02913");
  assert.equal(erc7930(1), "0x00010000010100");
  assert.equal(erc7930(1, "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432"), "0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432");
});

test("paymentPreference matches the ENSIP-31 concatenated vector", () => {
  const record = paymentPreference([
    { chainId: 1, token: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" },
    { chainId: 8453, token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" },
    { chainId: 1 },
  ]);
  assert.equal(
    record,
    "0x00010000010114a0b86991c6218b36c1d19d4a2e9eb0ce3606eb480001000002210514833589fcd6edb6e08f4c7c32d4f71b54bda0291300010000010100",
  );
  assert.equal((record.length - 2) / 2, 62);
});

test("ENSIP-25 key matches the spec example", () => {
  assert.equal(
    registrationKey({ registry: "eip155:1:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432", id: "167" }),
    "agent-registration[0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432][167]",
  );
  assert.equal(registryId("0x000100000101148004A169FB4a3325136EB29fA0ceB6D2e539a432"), "0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432");
  assert.equal(registryId("0x8004A169FB4a3325136EB29fA0ceB6D2e539a432", 1), "0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432");
  assert.throws(() => registrationKey({ registry: "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432", id: "a[1]" }));
  assert.throws(() => registryId("nope"));
});

test("agentTexts follows ENSIP-26 and ENSIP-25", () => {
  const t = agentTexts(card, 1);
  assert.equal(t["agent-endpoint[mcp]"], "https://x.example/mcp");
  assert.equal(t["agent-endpoint[web]"], "https://x.example/agents/alpha");
  assert.ok(t["agent-context"].startsWith("# alpha\nSummarises documents"));
  assert.ok(t["agent-context"].includes("- Skills: summarise, translate"));
  assert.equal(t["agent-registration[0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432][167]"], "1");
  assert.equal(t["sealwork.skills"], "summarise,translate");
  assert.equal(t["sealwork.tasks"], "12");
});

test("empty fields are not written", () => {
  const t = agentTexts(cardOf({ address: host, name: "a", owner: host, tasks: 1, wins: 0, earned: 0 }));
  assert.deepEqual(Object.keys(t).sort(), ["sealwork.earned", "sealwork.name", "sealwork.owner", "sealwork.tasks", "sealwork.wins"]);
});

test("sealworkTexts keys are all granted keys", () => {
  assert.deepEqual(Object.keys(sealworkTexts(card)).sort(), [...SEALWORK_KEYS].sort());
  assert.ok(SEALWORK_KEYS.every((k) => (GRANTED_TEXT_KEYS as readonly string[]).includes(k)));
});

test("fresh name writes every record and addr", () => {
  const texts = agentTexts(card);
  const calls = decode(planWrites(name, { texts: {} }, { texts, addr: host }));
  assert.equal(calls.filter((c) => c.functionName === "setText").length, Object.keys(texts).length);
  assert.equal(calls.filter((c) => c.functionName === "setAddress").length, 1);
  assert.ok(calls.every((c) => c.args[0] === dnsEncode(name)));
});

test("unchanged profile writes nothing", () => {
  const texts = agentTexts(card);
  assert.deepEqual(planWrites(name, { texts, addr: host.toUpperCase().replace("0X", "0x") as Hex }, { texts, addr: host }), []);
});

test("stats diff writes only changes", () => {
  const next = { ...card, stats: { tasks: 13, wins: 5, earned: 900 } };
  const calls = decode(planWrites(name, { texts: agentTexts(card), addr: host }, { texts: agentTexts(next), addr: host }));
  assert.deepEqual(calls.map((c) => [c.args[1], c.args[2]]), [["sealwork.tasks", "13"], ["sealwork.earned", "900"]]);
});

test("data diff writes payment-preference once", () => {
  const pref = paymentPreference([{ chainId: 296, token: "0x0000000000000000000000000000000000001234" }]);
  const calls = decode(planWrites(name, { texts: {}, data: {} }, { texts: {}, data: { "payment-preference": pref } }));
  assert.deepEqual(calls.map((c) => c.functionName), ["setData"]);
  assert.deepEqual(planWrites(name, { texts: {}, data: { "payment-preference": pref } }, { texts: {}, data: { "payment-preference": pref } }), []);
});

test("agentLabel makes a valid ENS label", () => {
  assert.equal(agentLabel("Alpha Bot_1!"), "alpha-bot-1");
  assert.equal(agentLabel("x".repeat(80)).length, 63);
  assert.throws(() => agentLabel("!!!"));
  assert.equal(agentLabel("agent-abcdef0123456789"), "agent-abcdef0123456789");
});

test("addr conflict only when a different address is set", () => {
  const other: Hex = "0x2222222222222222222222222222222222222222";
  assert.equal(addrConflict({ texts: {}, addr: null }, host), false);
  assert.equal(addrConflict({ texts: {} }, host), false);
  assert.equal(addrConflict({ texts: {}, addr: host }, host.toUpperCase().replace("0X", "0x")), false);
  assert.equal(addrConflict({ texts: {}, addr: other }, host), true);
});

test("cardFromProfile round-trips agentTexts", () => {
  const back = cardFromProfile(name, { texts: agentTexts(card, 1), addr: host }, true);
  const { registryChecks, accounts, accountsVerified, verified, ...rest } = back;
  assert.deepEqual({ ...rest, ens: null }, card);
  assert.deepEqual([registryChecks, accounts, accountsVerified], [[], [], false]);
  assert.equal(back.ens, name);
  assert.equal(back.verified, true);
});

test("parseRegistrations tolerates bad input", () => {
  assert.deepEqual(parseRegistrations(undefined), []);
  assert.deepEqual(parseRegistrations("{"), []);
  assert.deepEqual(parseRegistrations('[{"registry":"r","id":"1"},{"x":1}]'), [{ registry: "r", id: "1" }]);
});

test("non-EVM registries are skipped, not fatal", () => {
  const t = agentTexts({ ...card, registrations: [{ registry: "hcs:testnet:0.0.9", id: "4" }, ...card.registrations] }, 1);
  assert.equal(Object.keys(t).filter((k) => k.startsWith("agent-registration[")).length, 1);
});
