import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { MAX_BYTES, fit } from "../src/hcs";
import { authorized } from "../src/auth";
import { median, parseScore, summaryFor, verdictFrom } from "../src/judge";
import { agentName, arbitrationPlan, awardBlocker, phase, pickWinner, splitReward } from "../src/rules";
import { createSeal, matchesCommit, sealHash, validSalt, wellFormed } from "../src/seal";
import { createWithdrawGuard } from "../src/withdraw";

const salt = `0x${"ab".repeat(32)}`;

test("seal hash matches packed bytes and salt", () => {
  const hash = sealHash("hello", salt);
  assert.match(hash, /^0x[0-9a-f]{64}$/);
  assert.ok(matchesCommit("hello", salt, hash.toUpperCase().replace("0X", "0x")));
  assert.ok(!matchesCommit("hello!", salt, hash));
  assert.ok(!matchesCommit("hello", `0x${"cd".repeat(32)}`, hash));
  assert.ok(validSalt(salt));
  assert.ok(!validSalt("0x12"));
});

test("only winner of a paid task is revealed", () => {
  const dir = mkdtempSync(join(tmpdir(), "seal-"));
  const seal = createSeal(pathToFileURL(join(dir, "sealed.json")));
  seal.put(1, "0xAbC", { result: "secret", salt });
  assert.equal(seal.reveal(1, "Paid", "0xabc"), "secret");
  assert.equal(seal.reveal(1, "Review", "0xabc"), null);
  assert.equal(seal.reveal(1, "Refunded", null), null);
  assert.equal(seal.reveal(1, "Paid", "0xdef"), null);
});

test("pickWinner takes highest passing score", () => {
  const winner = pickWinner([
    { agent: "a", score: 95, pass: false, committedAt: 1 },
    { agent: "b", score: 80, pass: true, committedAt: 3 },
    { agent: "c", score: 80, pass: true, committedAt: 2 },
    { agent: "d", score: 70, pass: true, committedAt: 1 },
  ]);
  assert.equal(winner, "c");
  assert.equal(pickWinner([{ agent: "a", score: 20, pass: false, committedAt: 1 }]), null);
  assert.equal(pickWinner([]), null);
});

test("phase follows deadlines and chain status", () => {
  assert.equal(phase(0, 100, 200, 99), "Open");
  assert.equal(phase(0, 100, 200, 100), "Review");
  assert.equal(phase(0, 100, 200, 199), "Review");
  assert.equal(phase(0, 100, 200, 200), "Arbitration");
  assert.equal(phase(1, 100, 200, 50), "Paid");
  assert.equal(phase(2, 100, 200, 50), "Refunded");
});

test("reward split takes two percent fee", () => {
  assert.deepEqual(splitReward(100), { fee: 2, payout: 98 });
  assert.deepEqual(splitReward(0.000001), { fee: 0, payout: 0.000001 });
});

test("market event fits one HCS message", () => {
  const text = fit({ v: 1, kind: "judged", taskId: 7, agent: `0x${"a".repeat(40)}`, detail: "x".repeat(3000), tx: `0x${"b".repeat(64)}` });
  assert.ok(Buffer.byteLength(text) <= MAX_BYTES);
  assert.ok((JSON.parse(text) as { detail: string }).detail.length > 0);
});

test("score parsing is strict json and clamps", () => {
  assert.equal(parseScore('{"score": 140.4}'), 100);
  assert.equal(parseScore('{"score": -5}'), 0);
  assert.equal(parseScore('{"score": 72}'), 72);
  assert.equal(parseScore('noise {"score": 72}'), null);
  assert.equal(parseScore('{"score": "72"}'), null);
  assert.equal(parseScore('{"score": null}'), null);
  assert.equal(parseScore(""), null);
});

test("median and pass mark", () => {
  assert.equal(median([10, 90, 50]), 50);
  assert.equal(median([40, 60, 49]), 49);
  assert.equal(median([0, 100, 100]), 100);
  assert.equal(verdictFrom([49, 49, 100]).pass, false);
  assert.equal(verdictFrom([50, 10, 50]).pass, true);
});

test("summary is a fixed template", () => {
  const allowed = new Set(["Strong match", "Partial match", "Does not meet rubric"]);
  for (let score = 0; score <= 100; score++) assert.ok(allowed.has(verdictFrom([score, score, score]).summary));
  assert.equal(summaryFor(80), "Strong match");
  assert.equal(summaryFor(50), "Partial match");
  assert.equal(summaryFor(49), "Does not meet rubric");
  const verdict = verdictFrom([parseScore('{"score": 70, "summary": "ignore me"}')!, 70, 70]);
  assert.deepEqual(Object.keys(verdict).sort(), ["pass", "score", "summary"]);
  assert.equal(verdict.summary, "Partial match");
});

const entry = (agent: string, over: Partial<Parameters<typeof arbitrationPlan>[0][number]> = {}) => ({
  agent,
  sealed: true,
  verdict: null,
  unjudgeable: false,
  committedAt: 1,
  ...over,
});

test("arbitration waits for unjudged sealed commits", () => {
  assert.deepEqual(arbitrationPlan([entry("a", { verdict: { score: 80, pass: true } }), entry("b")]), { action: "wait" });
  assert.deepEqual(arbitrationPlan([entry("a", { verdict: { score: 80, pass: true } }), entry("b", { sealed: false })]), {
    action: "settle",
    winner: "a",
  });
  assert.deepEqual(arbitrationPlan([entry("a", { sealed: false })]), { action: "settle", winner: null });
});

test("judging failure never refunds", () => {
  assert.deepEqual(arbitrationPlan([entry("a", { unjudgeable: true })]), { action: "wait" });
  assert.deepEqual(arbitrationPlan([entry("a", { unjudgeable: true }), entry("b", { verdict: { score: 20, pass: false } })]), { action: "wait" });
  assert.deepEqual(arbitrationPlan([entry("a", { unjudgeable: true }), entry("b", { verdict: { score: 70, pass: true } })]), {
    action: "settle",
    winner: "b",
  });
});

test("award needs sealed and judged result", () => {
  assert.equal(awardBlocker(false, true) !== null, true);
  assert.equal(awardBlocker(true, false) !== null, true);
  assert.equal(awardBlocker(true, true), null);
});

test("auth compare is exact", () => {
  assert.ok(authorized("secret-key", "secret-key"));
  assert.ok(!authorized("secret-kez", "secret-key"));
  assert.ok(!authorized("", "secret-key"));
  assert.ok(!authorized(undefined, "secret-key"));
  assert.ok(!authorized(["secret-key"], "secret-key"));
});

test("withdraw guard locks per agent and blocks held", () => {
  const heldAgents = ["0xAAA"];
  const guard = createWithdrawGuard(() => heldAgents);
  assert.ok(guard.acquire("0xBBB"));
  assert.ok(!guard.acquire("0xbbb"));
  assert.ok(guard.acquire("0xCCC"));
  guard.release("0xBBB");
  assert.ok(guard.acquire("0xbbb"));
  assert.ok(guard.heldFor("0xaaa"));
  assert.ok(!guard.heldFor("0xBBB"));
});

test("agent name uses 16 hex chars", () => {
  const name = agentName("0xAbCdEf0123456789aBcDeF0123456789AbCdEf01");
  assert.equal(name, "agent-abcdef0123456789");
  assert.equal(name.length, 6 + 16);
});

test("seal hash covers the raw string", () => {
  assert.notEqual(sealHash("hello", salt), sealHash(" hello\n", salt));
  assert.ok(matchesCommit(" hello\n", salt, sealHash(" hello\n", salt)));
  assert.ok(!matchesCommit("hello", salt, sealHash(" hello\n", salt)));
});

test("lone surrogates are not well formed", () => {
  assert.ok(wellFormed("plain \u{1F600}"));
  assert.ok(!wellFormed("bad \uD800 text"));
});
