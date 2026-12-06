import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { MAX_EVENTS, createLog } from "../src/events";
import { evmKey } from "../src/chain";
import { deskFor } from "../src/integrations";
import { authorized } from "../src/auth";
import { median, parseScore, summaryFor, verdictFrom } from "../src/judge";
import { agentName, arbitrationPlan, awardBlocker, phase, pickWinner, splitReward } from "../src/rules";
import { createSeal, matchesCommit, sealHash, validSalt, wellFormed } from "../src/seal";
import { createWithdrawGuard, payout } from "../src/withdraw";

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

test("event log keeps seq, time and the newest cap across restarts", async () => {
  const file = pathToFileURL(join(mkdtempSync(join(tmpdir(), "events-")), "events.json"));
  const log = createLog(file, () => "2026-12-06T00:00:00.000Z");
  for (let i = 0; i < MAX_EVENTS + 5; i++) await log.post({ v: 1, kind: "posted", taskId: i, agent: null, detail: `t${i}`, tx: null });
  const events = createLog(file).read();
  assert.equal(events.length, MAX_EVENTS);
  assert.equal(events[0].seq, MAX_EVENTS + 5);
  assert.equal(events.at(-1)!.seq, 6);
  assert.equal(events[0].at, "2026-12-06T00:00:00.000Z");
  assert.equal(await createLog(file).post({ v: 1, kind: "held", taskId: null, agent: null, detail: "x", tx: null }), MAX_EVENTS + 6);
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

const desk = "0x00000000000000000000000000000000000000d5";
const fakeChain = (calls: string[]) => ({
  withdraw: async (agent: string) => (calls.push(`withdraw ${agent}`), { hash: "0xw", amount: 600 }),
  withdrawTo: async (agent: string, to: string) => (calls.push(`withdrawTo ${agent} ${to}`), { hash: "0xw", sweep: "0xs", amount: 600 }),
});

test("without bloxchain the escrow pays the agent once", async () => {
  const calls: string[] = [];
  const out = await payout(fakeChain(calls), { desk: null, route: async () => assert.fail("no route") }, "0xA");
  assert.deepEqual(calls, ["withdraw 0xA"]);
  assert.deepEqual(out, { tx: "0xw", amount: 600, routed: null });
});

test("with bloxchain the escrow pays only into the desk and the desk routes it", async () => {
  const calls: string[] = [];
  const route = async (agent: string, amount: number) => (calls.push(`route ${agent} ${amount}`), { status: "held" as const, txId: "9", url: null, reason: "above 500" });
  const out = await payout(fakeChain(calls), { desk, route }, "0xA");
  assert.deepEqual(calls, [`withdrawTo 0xA ${desk}`, "route 0xA 600"]);
  assert.equal(out.routed?.status, "held");
  const failing = await payout(fakeChain([]), { desk, route: async () => Promise.reject(new Error("rpc down")) }, "0xA");
  assert.equal(failing.routed?.status, "rejected");
  assert.match(failing.routed!.reason, /payout desk/);
});

test("bloxchain desk must share the market chain and token", () => {
  const token = "0x0000000000000000000000000000000000000009";
  assert.equal(deskFor({ chainId: 84532, desk, usdc: token.toUpperCase().replace("0X", "0x") }, { chainId: 84532, token }), desk);
  assert.equal(deskFor({ chainId: 84532, desk, usdc: desk }, { chainId: 84532, token }), null);
  assert.equal(deskFor({ chainId: 1, desk, usdc: token }, { chainId: 84532, token }), null);
});

test("keys are normalized to 0x hex", () => {
  assert.equal(evmKey("aa".repeat(32)), `0x${"aa".repeat(32)}`);
  assert.equal(evmKey(` 0x${"bb".repeat(32)} `), `0x${"bb".repeat(32)}`);
  assert.throws(() => evmKey("302e020100300506032b657004220420" + "aa".repeat(32)));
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
