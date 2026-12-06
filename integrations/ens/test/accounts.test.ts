import { test } from "node:test";
import assert from "node:assert/strict";
import { hashDomain, keccak256, stringToBytes, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  accountsKey,
  consentDomain,
  consentRecords,
  consentTypes,
  decodeAccounts,
  decodeChains,
  decodeProof,
  encodeAccounts,
  encodeChains,
  encodeProof,
  needsRenewal,
  proofKey,
  signConsent,
  verifyConsent,
} from "../src/accounts";
import { agentTexts } from "../src/records";
import type { AgentCard } from "../../../packages/shared/src/market";

const name = "agent.example.eth";
const NOW = 1_780_000_000;
const key = generatePrivateKey();
const account = privateKeyToAccount(key).address;

test("type hashes match ENSIP-28 constants", () => {
  assert.equal(keccak256(stringToBytes("Consent(bytes32 node,uint256 accountChainId,address account,uint256 expiresAt)")), "0x8dff32c14409d396587044aa7663b77f60b1d374ec13710f3f0acdc3a810a94d");
  assert.equal(keccak256(stringToBytes("EIP712Domain(string name,string version,uint256 chainId)")), "0xc2f8787176b8ac6bf7215b4adcc1e069bf4ab82d9ab1df05a57a91d425935b6e");
  assert.equal(consentTypes.Consent.length, 4);
});

test("domain separators match ENSIP-28 for mainnet and Sepolia", () => {
  const sep = (chainId: number) =>
    hashDomain({ domain: { ...consentDomain(chainId), chainId: BigInt(chainId) }, types: { EIP712Domain: [{ name: "name", type: "string" }, { name: "version", type: "string" }, { name: "chainId", type: "uint256" }] } });
  assert.equal(sep(1), "0xefbd5fd6831eeaf1b039217878898cb25c5afb12a1789321e1e4b870d56bdab0");
  assert.equal(sep(11155111), "0x0e8de794261382cbb6e04b05bebc36d7e32e3461ee7f992d81fb7236a1419cd6");
});

test("record keys and encodings", () => {
  assert.equal(accountsKey(1), "accounts[1]");
  assert.equal(proofKey(1, "0xABCDEFabcdefABCDEFabcdefABCDEFabcdefABCD"), "accounts[1][0xabcdefabcdefabcdefabcdefabcdefabcdefabcd]");
  const two = ["0x1111111111111111111111111111111111111111", "0x2222222222222222222222222222222222222222"];
  const raw = encodeAccounts(two);
  assert.equal(raw.length, 2 + 128);
  assert.equal(raw.slice(2, 66), `${"0".repeat(24)}${"1".repeat(40)}`);
  assert.deepEqual(decodeAccounts(raw), two);
  assert.deepEqual(decodeAccounts("0x1234"), []);
  assert.deepEqual(decodeAccounts(`0x${"f".repeat(64)}` as Hex), []);
  assert.deepEqual(decodeChains(encodeChains([1, 84532])), [1, 84532]);
  const proof = encodeProof(1798761600, "0xabcd");
  assert.deepEqual(decodeProof(proof), { expiresAt: 1798761600, signature: "0xabcd" });
  assert.equal(decodeProof("0x"), null);
});

test("signed consent verifies and recovers the account", async () => {
  const c = await signConsent(key, name, 11155111, { chainId: 84532, expiresAt: NOW + 1000 });
  assert.equal(c.account, account);
  const ok = await verifyConsent(name, 11155111, c, encodeProof(c.expiresAt, c.signature), NOW);
  assert.deepEqual([ok.verified, ok.reason], [true, null]);
});

test("consent fails for wrong name, chain, account, expiry and empties", async () => {
  const c = await signConsent(key, name, 11155111, { chainId: 84532, expiresAt: NOW + 1000 });
  const proof = encodeProof(c.expiresAt, c.signature);
  const other = privateKeyToAccount(generatePrivateKey()).address;
  assert.equal((await verifyConsent("other.example.eth", 11155111, c, proof, NOW)).verified, false);
  assert.equal((await verifyConsent(name, 1, c, proof, NOW)).verified, false);
  assert.equal((await verifyConsent(name, 11155111, { chainId: 295, account: c.account }, proof, NOW)).verified, false);
  assert.equal((await verifyConsent(name, 11155111, { chainId: 84532, account: other }, proof, NOW)).reason, "signer is not the account");
  assert.equal((await verifyConsent(name, 11155111, c, proof, c.expiresAt)).reason, "expired");
  assert.equal((await verifyConsent(name, 11155111, c, undefined, NOW)).reason, "no proof record");
  assert.equal((await verifyConsent(name, 11155111, c, encodeProof(0, c.signature), NOW)).reason, "empty proof");
  assert.equal((await verifyConsent(name, 11155111, c, encodeProof(c.expiresAt, "0x"), NOW)).reason, "empty proof");
  const far = await signConsent(key, name, 11155111, { chainId: 84532, expiresAt: NOW + 3 * 365 * 86400 });
  assert.equal((await verifyConsent(name, 11155111, far, encodeProof(far.expiresAt, far.signature), NOW)).reason, "expiry too far");
  assert.equal((await verifyConsent(name, 11155111, c, encodeProof(c.expiresAt + 1, c.signature), NOW)).verified, false);
});

test("consentRecords builds listing, chains and proofs", async () => {
  const c = await signConsent(key, name, 11155111, { chainId: 84532, expiresAt: NOW + 1000 });
  const r = consentRecords([c]);
  assert.deepEqual(Object.keys(r).sort(), ["accounts-chains", "accounts[84532]", proofKey(84532, c.account)].sort());
  assert.deepEqual(decodeAccounts(r["accounts[84532]"]), [c.account]);
  assert.deepEqual(consentRecords([]), {});
});

test("needsRenewal within 30 days or missing", async () => {
  const c = await signConsent(key, name, 11155111, { chainId: 84532, expiresAt: NOW + 86400 });
  assert.equal(needsRenewal(undefined, NOW), true);
  assert.equal(needsRenewal(c, NOW), true);
  assert.equal(needsRenewal({ ...c, expiresAt: NOW + 90 * 86400 }, NOW), false);
});

test("retired card clears endpoints and sets status", () => {
  const card: AgentCard = {
    name: "a", ens: null, address: account, owner: account, description: "d", url: "u",
    endpoints: { api: "a", mcp: null, card: "c" }, skills: [], stats: { tasks: 0, wins: 0, earned: 0 },
    registrations: [], status: "retired",
  };
  const t = agentTexts(card);
  assert.equal(t["addpay.status"], "retired");
  assert.equal(t["agent-endpoint[web]"], "");
  assert.equal(t["agent-endpoint[api]"], "");
  assert.equal(t["agent-context"], "");
});
