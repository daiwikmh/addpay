import { test } from "node:test";
import assert from "node:assert/strict";
import { Wallet, hexlify, randomBytes } from "ethers";
import { PrivateKey } from "@hashgraph/sdk";
import { inferenceEntry, keyAddresses } from "../src/economy";
import { HIDDEN_KINDS, controlledSet, createBook, entryMessage, isExternal, parseEntry, totalsOf, txUrl, viewOf, type NewEntry } from "../src/ledger";
import { degradeNext, mayBuyInputs, mayCommit, quotePrice } from "../src/pricing";
import { WINDOW_SECS, rateLimiter, signRegistration, verifyRegistration } from "../src/register";
import { createSpendCap } from "../src/spend";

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
  const controlled = controlledSet([OPERATOR, "0.0.1234"]);
  assert.equal(isExternal(OUTSIDER, controlled), true);
  assert.equal(isExternal(OPERATOR.toLowerCase(), controlled), false);
  assert.equal(isExternal("0.0.1234", controlled), false);
  assert.equal(isExternal("0.0.9999", controlled), true);
  assert.equal(isExternal(null, controlled), false);
  assert.equal(isExternal("", controlled), false);
});

test("key addresses are derived from env keys", () => {
  const key = PrivateKey.generateECDSA();
  const found = keyAddresses({ SOME_KEY: key.toStringRaw(), OTHER_KEYS: `junk,${key.toStringRaw()}`, NOTAKEY: "x" });
  assert.equal(found.length, 2);
  assert.equal(found[0], new Wallet(`0x${key.toStringRaw()}`).address);
});

test("book is idempotent and survives rebuild", async () => {
  const posted: string[] = [];
  const book = createBook({ post: async (m) => (posted.push(m), posted.length) });
  assert.equal(await book.record(entry()), true);
  assert.equal(await book.record(entry()), false);
  assert.equal(posted.length, 1);
  const reloaded = createBook({ post: async (m) => (posted.push(m), posted.length) });
  const parsed = parseEntry(JSON.parse(posted[0]), 7)!;
  reloaded.load([parsed, parsed]);
  assert.equal(await reloaded.record(entry()), false);
  assert.equal(posted.length, 1);
  assert.equal(reloaded.all().length, 1);
  assert.equal(reloaded.all()[0].seq, 7);
});

test("failed posts stay pending and flush once", async () => {
  let fail = true;
  let seq = 0;
  const book = createBook({
    post: async () => {
      if (fail) throw new Error("down");
      return ++seq;
    },
  });
  await book.record(entry());
  assert.equal(book.pendingCount(), 1);
  assert.equal(await book.record(entry()), false);
  fail = false;
  await book.flush();
  await book.flush();
  assert.equal(book.pendingCount(), 0);
  assert.equal(seq, 1);
  assert.equal(book.all()[0].seq, 1);
});

test("headline excludes internal revenue and nets costs per unit", () => {
  const rows = [
    entry({ id: "a", amount: 10 }),
    entry({ id: "b", amount: 50, external: false, counterparty: OPERATOR }),
    entry({ id: "c", kind: "cost", source: "network-fee", amount: 0.5, unit: "HBAR", external: true }),
    entry({ id: "d", kind: "cost", source: "inference", amount: 0.25, unit: "USD", external: false }),
  ].map((e, i) => ({ ...e, at: "2026-01-01T00:00:00.000Z", seq: i }));
  const t = totalsOf(rows);
  assert.deepEqual(t.revenueExternal, { tUSDC: 10 });
  assert.deepEqual(t.revenueInternal, { tUSDC: 50 });
  assert.deepEqual(t.costsByType, { "network-fee": { HBAR: 0.5 }, inference: { USD: 0.25 } });
  assert.deepEqual(t.net, { tUSDC: 10, HBAR: -0.5, USD: -0.25 });
  const view = viewOf({ entries: rows, network: "testnet", topicId: "0.0.1", agents: [{ agent: "atlas", accountId: "0.0.2", level: "normal", balanceHbar: 3 }] });
  assert.deepEqual(view.headline.revenueExternal, { tUSDC: 10 });
  assert.equal(view.agents[0].accountId, "0.0.2");
  assert.ok(view.entries.every((e) => e.messageUrl === null || e.messageUrl.startsWith("https://hashscan.io/testnet/topic/0.0.1/message/")));
});

test("entry messages fit HCS and keep both kinds", () => {
  const long = entry({ note: "x".repeat(3000) });
  const text = entryMessage({ ...long, at: "2026-01-01T00:00:00.000Z" });
  assert.ok(Buffer.byteLength(text) <= 1024);
  const raw = JSON.parse(text);
  assert.equal(raw.kind, "ledger.entry");
  assert.equal(raw.entryKind, "revenue");
  assert.equal(parseEntry(raw, 3)?.kind, "revenue");
  assert.equal(parseEntry({ ...raw, amount: -1 }, 3), null);
  assert.equal(parseEntry({ ...raw, kind: "posted" }, 3), null);
  assert.ok(HIDDEN_KINDS.has("ledger.entry") && HIDDEN_KINDS.has("ledger.status") && HIDDEN_KINDS.has("agent.registered"));
});

test("hashscan links use https and the transaction form", () => {
  assert.equal(txUrl("testnet", "0.0.123@1700000000.123456789"), "https://hashscan.io/testnet/transaction/0.0.123-1700000000-123456789");
  assert.equal(txUrl("testnet", "0x" + "ab".repeat(32)), `https://hashscan.io/testnet/transaction/0x${"ab".repeat(32)}`);
  assert.equal(txUrl("testnet", "javascript:alert(1)"), null);
  assert.equal(txUrl("testnet", null), null);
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
  const signed = await signRegistration(wallet, spec, 5, 296, now, nonce);
  const seen = new Set<string>();
  assert.deepEqual(verifyRegistration(signed, 296, now, seen), { ok: true, signer: wallet.address });
  assert.deepEqual(verifyRegistration(signed, 296, now, seen), { ok: false, error: "nonce already used" });
  const forged = { ...(await signRegistration(other, spec, 5, 296, now, hexlify(randomBytes(16)))), requester: wallet.address };
  assert.deepEqual(verifyRegistration(forged, 296, now, new Set()), { ok: false, error: "signer is not the requester" });
  const late = await signRegistration(wallet, spec, 5, 296, now - WINDOW_SECS - 1, hexlify(randomBytes(16)));
  assert.deepEqual(verifyRegistration(late, 296, now, new Set()), { ok: false, error: "registration expired" });
  const early = await signRegistration(wallet, spec, 5, 296, now + WINDOW_SECS + 1, hexlify(randomBytes(16)));
  assert.equal(verifyRegistration(early, 296, now, new Set()).ok, false);
  assert.deepEqual(verifyRegistration(signed, 295, now, new Set()), { ok: false, error: "wrong chain id" });
});

test("registration binds the spec, task id and chain", async () => {
  const wallet = Wallet.createRandom();
  const now = 1_800_000_000;
  const signed = await signRegistration(wallet, spec, 5, 296, now, hexlify(randomBytes(16)));
  for (const tampered of [{ ...signed, brief: "other" }, { ...signed, title: "other" }, { ...signed, rubric: "other" }, { ...signed, taskId: 6 }, { ...signed, nonce: hexlify(randomBytes(16)) }]) {
    assert.equal(verifyRegistration(tampered, 296, now, new Set()).ok, false);
  }
  assert.equal(verifyRegistration({ ...signed, signature: "0x00" }, 296, now, new Set()).ok, false);
});

test("rate limiter blocks bursts and recovers", () => {
  let now = 0;
  const allow = rateLimiter(2, 1000, () => now);
  assert.deepEqual([allow("a"), allow("a"), allow("a"), allow("b")], [true, true, false, true]);
  now = 1001;
  assert.equal(allow("a"), true);
});

test("quotePrice covers cost, margin and low balance surcharge", () => {
  assert.equal(quotePrice(1000, 2000, 10_000, 5000), 1200);
  assert.equal(quotePrice(1000, 2000, 2500, 5000), 1800);
  assert.equal(quotePrice(1000, 2000, 0, 5000), 2400);
  assert.equal(quotePrice(1000, 2000, -50, 5000), 2400);
  assert.equal(quotePrice(1000, 0, 0, 0), 1000);
  assert.equal(quotePrice(0, 0, 100, 100), 1);
  assert.throws(() => quotePrice(-1, 0, 0, 0));
  assert.throws(() => quotePrice(Number.NaN, 0, 0, 0));
  assert.ok(quotePrice(1000, 2000, 100, 5000) >= quotePrice(1000, 2000, 4000, 5000));
});

test("degrade policy steps down, then resumes with hysteresis", () => {
  const floors = { inputs: 20, commits: 5, resume: 0.1 };
  assert.equal(degradeNext("normal", 50, floors), "normal");
  assert.equal(degradeNext("normal", 19, floors), "no-inputs");
  assert.equal(degradeNext("normal", 4, floors), "no-commits");
  assert.equal(degradeNext("no-inputs", 21, floors), "no-inputs");
  assert.equal(degradeNext("no-inputs", 22, floors), "normal");
  assert.equal(degradeNext("no-commits", 5.2, floors), "no-commits");
  assert.equal(degradeNext("no-commits", 5.5, floors), "no-inputs");
  assert.equal(degradeNext("no-commits", 30, floors), "normal");
  assert.deepEqual([mayBuyInputs("normal"), mayBuyInputs("no-inputs"), mayBuyInputs("no-commits")], [true, false, false]);
  assert.deepEqual([mayCommit("normal"), mayCommit("no-inputs"), mayCommit("no-commits")], [true, true, false]);
});

test("spend cap reserves, releases and rolls the day", () => {
  let now = Date.UTC(2026, 0, 1, 12);
  const cap = createSpendCap(100, 30, () => now);
  assert.equal(cap.reserve("a", 50), true);
  assert.equal(cap.reserve("b", 30), false);
  assert.equal(cap.reserve("a", 1), false);
  cap.release("a");
  assert.equal(cap.spent(), 30);
  assert.equal(cap.reserve("c", 70), true);
  cap.confirm("c");
  cap.release("c");
  assert.equal(cap.spent(), 100);
  assert.equal(cap.reserve("d", 1), false);
  now += 86_400_000;
  assert.equal(cap.spent(), 0);
  assert.equal(cap.reserve("e", 100), true);
  assert.equal(cap.reserve("f", Number.NaN), false);
  assert.equal(cap.reserve("g", -5), false);
});
