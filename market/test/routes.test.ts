import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { Wallet, hexlify, randomBytes } from "ethers";
import type { Economy } from "../src/economy";
import { specHashOf } from "../src/meta";
import { signRegistration } from "../src/register";
import { OPEN_ROUTES, registerEconomy } from "../src/routes/economy";
import { schemas } from "../src/mcpTools";

const spec = { title: "Audit this", brief: "Check the claim", rubric: "Cites evidence" };

function build(over: { gate?: unknown; verdict?: unknown } = {}) {
  const requester = Wallet.createRandom();
  const tasks: Record<number, { requester: string; specHash: string; reward: number }> = {
    7: { requester: requester.address, specHash: specHashOf(spec), reward: 5 },
    8: { requester: Wallet.createRandom().address, specHash: specHashOf(spec), reward: 5 },
  };
  const stored: Record<string, unknown> = {};
  const events: string[] = [];
  const sales: unknown[][] = [];
  let settled = 0;
  const economy = {
    view: () => ({ ok: true }),
    price: async () => 100,
    sale: async (...args: unknown[]) => void sales.push(args),
    paywall: {
      gate: async () =>
        over.gate ?? {
          status: 200,
          payer: "0.0.777",
          requirements: { amount: "100" },
          settle: async () => (settled++, { success: true, transaction: "0.0.5@1.2", payer: "0.0.777", network: "hedera:testnet", amount: "100" }),
        },
    },
  } as unknown as Economy;
  const app = Fastify();
  registerEconomy(app, {
    config: { PUBLIC_URL: "http://x" } as never,
    network: "testnet",
    economy,
    judge: async () => (over.verdict === undefined ? { score: 72, pass: true, summary: "Partial match" } : (over.verdict as never)),
    chain: { task: async (id: number) => tasks[id] ?? Promise.reject(new Error("none")) } as never,
    meta: { data: { tasks: stored }, task: (id: number, patch: unknown) => void (stored[id] = patch) } as never,
    invalidate: () => undefined,
    emit: async (e) => (events.push(e.detail), 1),
  });
  return { app, requester, stored, events, sales, settled: () => settled };
}

const sign = (w: { address: string; signMessage: (m: string) => Promise<string> }, taskId: number, over = {}) => signRegistration(w, spec, taskId, 296, Math.floor(Date.now() / 1000), hexlify(randomBytes(16))).then((r) => ({ ...r, ...over }));

test("open routes are exempt from the secret header", () => {
  assert.ok(OPEN_ROUTES.has("/api/market/tasks/register") && OPEN_ROUTES.has("/api/market/paid/review"));
});

test("register stores a signed external task once", async () => {
  const { app, requester, stored, events } = build();
  const res = await app.inject({ method: "POST", url: "/api/market/tasks/register", payload: await sign(requester, 7) });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(stored[7], spec);
  assert.match(events[0], /external requester/);
  const again = await app.inject({ method: "POST", url: "/api/market/tasks/register", payload: await sign(requester, 7) });
  assert.equal(again.statusCode, 200);
  assert.equal(events.length, 1);
});

test("register rejects wrong signer, wrong poster, bad spec and replays", async () => {
  const { app, requester } = build();
  const post = (payload: unknown) => app.inject({ method: "POST", url: "/api/market/tasks/register", payload: payload as never });
  const intruder = Wallet.createRandom();
  assert.equal((await post(await sign(intruder, 7, { requester: requester.address }))).statusCode, 401);
  assert.equal((await post(await sign(requester, 8))).statusCode, 403);
  assert.equal((await post(await sign(requester, 99))).statusCode, 403);
  const other = await signRegistration(requester, { ...spec, brief: "different" }, 7, 296, Math.floor(Date.now() / 1000), hexlify(randomBytes(16)));
  assert.equal((await post(other)).statusCode, 400);
  const good = await sign(requester, 7);
  assert.equal((await post(good)).statusCode, 200);
  assert.equal((await post(good)).statusCode, 401);
  assert.equal((await post({ ...good, title: "x".repeat(500) })).statusCode, 400);
  const stale = await signRegistration(requester, spec, 7, 296, 1000, hexlify(randomBytes(16)));
  assert.equal((await post(stale)).statusCode, 401);
});

test("paid review returns only score, pass and band after settlement", async () => {
  const { app, sales, settled } = build();
  const res = await app.inject({ method: "POST", url: "/api/market/paid/review", payload: { text: "hello", rubric: "be good" } });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { score: 72, pass: true, band: "Partial match" });
  assert.ok(res.headers["payment-response"]);
  assert.equal(settled(), 1);
  assert.deepEqual(sales[0], ["0.0.777", "0.0.5@1.2", 100]);
});

test("paid review never settles on judge failure or missing payment", async () => {
  const failing = build({ verdict: null });
  const res = await failing.app.inject({ method: "GET", url: "/api/market/paid/review?text=a&rubric=b" });
  assert.equal(res.statusCode, 502);
  assert.equal(failing.settled(), 0);
  const unpaid = build({ gate: { status: 402, headers: { "PAYMENT-REQUIRED": "abc" }, body: { accepts: [] } } });
  const challenge = await unpaid.app.inject({ method: "GET", url: "/api/market/paid/review?text=a&rubric=b" });
  assert.equal(challenge.statusCode, 402);
  assert.equal(challenge.headers["payment-required"], "abc");
  assert.equal(unpaid.sales.length, 0);
  const bad = await unpaid.app.inject({ method: "POST", url: "/api/market/paid/review", payload: { text: "" } });
  assert.equal(bad.statusCode, 400);
});

test("new MCP schemas validate", () => {
  assert.ok(schemas.post_task.safeParse({ title: "t", brief: "b", rubric: "r", reward: 5 }).success);
  assert.ok(!schemas.post_task.safeParse({ title: "t", brief: "b", rubric: "r", reward: 0 }).success);
  assert.ok(schemas.award_task.safeParse({ taskId: "3", agent: "0x" + "a".repeat(40) }).success);
  assert.ok(!schemas.award_task.safeParse({ taskId: "3", agent: "bob" }).success);
});
