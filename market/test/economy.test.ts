import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Wallet, hexlify, randomBytes } from "ethers";
import { inferenceEntry, keyAddresses } from "../src/economy";
import { controlledSet, createBook, isExternal, totalsOf, txUrl, viewOf, type NewEntry } from "../src/ledger";
import { WINDOW_SECS, rateLimiter, signRegistration, verifyRegistration } from "../src/register";

const CHAIN = 84532;
const OPERATOR = "0xAbCdEf0000000000000000000000000000000001";
const OUTSIDER = "0x1234560000000000000000000000000000000002";

const entry = (over: Partial<NewEntry> = {}): NewEntry => ({
  id: "revenue:escrow:1:atlas",
  agent: "atlas",
  kind: "revenue",
  source: "escrow",
  amount: 9.8,
  unit: "tUSDC",
  counterparty: OUTSIDER,
  external: true,
  tx: "0x" + "ab".repeat(32),
  note: "task 1",
  ...over,
});

test("classification treats controlled and unknown counterparties as internal", () => {
  const controlled = controlledSet([OPERATOR]);
  assert.equal(isExternal(OUTSIDER, controlled), true);
  assert.equal(isExternal(OPERATOR.toLowerCase(), controlled), false);
  assert.equal(isExternal(null, controlled), false);
  assert.equal(isExternal("", controlled), false);
});

test("key addresses are derived from env keys", () => {
  const wallet = Wallet.createRandom();
  const found = keyAddresses({ SOME_KEY: wallet.privateKey, OTHER_KEYS: `junk,${wallet.privateKey.slice(2)}`, NOTAKEY: "x" });
  assert.equal(found.length, 2);
  assert.deepEqual(found, [wallet.address, wallet.address]);
});

test("book is idempotent and survives a restart", () => {
  const file = pathToFileURL(join(mkdtempSync(join(tmpdir(), "ledger-")), "ledger.json"));
  const book = createBook(file);
  assert.equal(book.record(entry()), true);
  assert.equal(book.record(entry()), false);
  const reloaded = createBook(file);
  assert.equal(reloaded.record(entry()), false);
  assert.equal(reloaded.all().length, 1);
  assert.equal(reloaded.all()[0].amount, 9.8);
});

test("headline excludes internal revenue and nets costs per unit", () => {
  const rows = [
    entry({ id: "a", amount: 10 }),
    entry({ id: "b", amount: 50, external: false, counterparty: OPERATOR }),
    entry({ id: "c", kind: "cost", source: "gas", amount: 0.5, unit: "ETH", external: true }),
    entry({ id: "d", kind: "cost", source: "inference", amount: 0.25, unit: "USD", external: false }),
  ].map((e) => ({ ...e, at: "2026-01-01T00:00:00.000Z" }));
  const t = totalsOf(rows);
  assert.deepEqual(t.revenueExternal, { tUSDC: 10 });
  assert.deepEqual(t.revenueInternal, { tUSDC: 50 });
  assert.deepEqual(t.costsByType, { gas: { ETH: 0.5 }, inference: { USD: 0.25 } });
  assert.deepEqual(t.net, { tUSDC: 10, ETH: -0.5, USD: -0.25 });
  const view = viewOf({ entries: rows, network: "base-sepolia", explorer: "https://sepolia.basescan.org", agents: ["atlas", "birch"] });
  assert.deepEqual(view.headline.revenueExternal, { tUSDC: 10 });
  assert.deepEqual(view.agents.map((a) => a.agent), ["atlas", "birch"]);
  assert.deepEqual(view.agents[1].net, {});
  assert.equal(view.entries[0].id, "d");
});

test("explorer links use the base sepolia transaction form", () => {
  const hash = "0x" + "ab".repeat(32);
  assert.equal(txUrl("https://sepolia.basescan.org", hash), `https://sepolia.basescan.org/tx/${hash}`);
  assert.equal(txUrl("https://sepolia.basescan.org", "javascript:alert(1)"), null);
  assert.equal(txUrl("https://sepolia.basescan.org", null), null);
  assert.equal(txUrl("", hash), null);
});

test("inference cost is estimated or labeled unpriced", () => {
  const usage = { promptTokens: 1000, completionTokens: 500 };
  const priced = inferenceEntry("atlas", usage, 2, 8);
  assert.equal(priced.amount, 0.006);
  assert.match(priced.note, /estimated, paid off-chain by the operator/);
  const unpriced = inferenceEntry("atlas", usage, null, null);
  assert.equal(unpriced.amount, 0);
  assert.match(unpriced.note, /^unpriced/);
});

const spec = { title: "t", brief: "b", rubric: "r" };

test("registration signature: valid, wrong signer, replay, expired", async () => {
  const wallet = Wallet.createRandom();
  const other = Wallet.createRandom();
  const now = 1_800_000_000;
  const nonce = hexlify(randomBytes(16));
  const signed = await signRegistration(wallet, spec, 5, CHAIN, now, nonce);
  const seen = new Set<string>();
  assert.deepEqual(verifyRegistration(signed, CHAIN, now, seen), { ok: true, signer: wallet.address });
  assert.deepEqual(verifyRegistration(signed, CHAIN, now, seen), { ok: false, error: "nonce already used" });
  const forged = { ...(await signRegistration(other, spec, 5, CHAIN, now, hexlify(randomBytes(16)))), requester: wallet.address };
  assert.deepEqual(verifyRegistration(forged, CHAIN, now, new Set()), { ok: false, error: "signer is not the requester" });
  const late = await signRegistration(wallet, spec, 5, CHAIN, now - WINDOW_SECS - 1, hexlify(randomBytes(16)));
  assert.deepEqual(verifyRegistration(late, CHAIN, now, new Set()), { ok: false, error: "registration expired" });
  const early = await signRegistration(wallet, spec, 5, CHAIN, now + WINDOW_SECS + 1, hexlify(randomBytes(16)));
  assert.equal(verifyRegistration(early, CHAIN, now, new Set()).ok, false);
  assert.deepEqual(verifyRegistration(signed, 1, now, new Set()), { ok: false, error: "wrong chain id" });
});

test("registration binds the spec, task id and chain", async () => {
  const wallet = Wallet.createRandom();
  const now = 1_800_000_000;
  const signed = await signRegistration(wallet, spec, 5, CHAIN, now, hexlify(randomBytes(16)));
  for (const tampered of [{ ...signed, brief: "other" }, { ...signed, title: "other" }, { ...signed, rubric: "other" }, { ...signed, taskId: 6 }, { ...signed, nonce: hexlify(randomBytes(16)) }]) {
    assert.equal(verifyRegistration(tampered, CHAIN, now, new Set()).ok, false);
  }
  assert.equal(verifyRegistration({ ...signed, signature: "0x00" }, CHAIN, now, new Set()).ok, false);
});

test("rate limiter blocks bursts and recovers", () => {
  let now = 0;
  const allow = rateLimiter(2, 1000, () => now);
  assert.deepEqual([allow("a"), allow("a"), allow("a"), allow("b")], [true, true, false, true]);
  now = 1001;
  assert.equal(allow("a"), true);
});
