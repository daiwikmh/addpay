import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { Wallet, hexlify, randomBytes } from "ethers";
import { specHashOf } from "../src/meta";
import { signRegistration } from "../src/register";
import { OPEN_ROUTES, registerEconomy } from "../src/routes/economy";
import { schemas } from "../src/mcpTools";

const CHAIN = 84532;
const spec = { title: "Audit this", brief: "Check the claim", rubric: "Cites evidence" };

function build() {
  const requester = Wallet.createRandom();
  const tasks: Record<number, { requester: string; specHash: string; reward: number }> = {
    7: { requester: requester.address, specHash: specHashOf(spec), reward: 5 },
    8: { requester: Wallet.createRandom().address, specHash: specHashOf(spec), reward: 5 },
  };
  const stored: Record<string, unknown> = {};
  const events: string[] = [];
  const app = Fastify();
  registerEconomy(app, {
    chainId: CHAIN,
    economy: { view: () => ({ ok: true }) } as never,
    chain: { task: async (id: number) => tasks[id] ?? Promise.reject(new Error("none")) } as never,
    meta: { data: { tasks: stored }, task: (id: number, patch: unknown) => void (stored[id] = patch) } as never,
    invalidate: () => undefined,
    emit: async (e) => (events.push(e.detail), 1),
  });
  return { app, requester, stored, events };
}

const sign = (w: { address: string; signMessage: (m: string) => Promise<string> }, taskId: number, over = {}) => signRegistration(w, spec, taskId, CHAIN, Math.floor(Date.now() / 1000), hexlify(randomBytes(16))).then((r) => ({ ...r, ...over }));

test("open routes are exempt from the secret header", () => {
  assert.deepEqual([...OPEN_ROUTES].sort(), ["/api/market/tasks/:id/result", "/api/market/tasks/register"]);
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
  const other = await signRegistration(requester, { ...spec, brief: "different" }, 7, CHAIN, Math.floor(Date.now() / 1000), hexlify(randomBytes(16)));
  assert.equal((await post(other)).statusCode, 400);
  const good = await sign(requester, 7);
  assert.equal((await post(good)).statusCode, 200);
  assert.equal((await post(good)).statusCode, 401);
  assert.equal((await post({ ...good, title: "x".repeat(500) })).statusCode, 400);
  const stale = await signRegistration(requester, spec, 7, CHAIN, 1000, hexlify(randomBytes(16)));
  assert.equal((await post(stale)).statusCode, 401);
});

test("register rejects a signature for another chain", async () => {
  const { app, requester } = build();
  const payload = await signRegistration(requester, spec, 7, 1, Math.floor(Date.now() / 1000), hexlify(randomBytes(16)));
  assert.equal((await app.inject({ method: "POST", url: "/api/market/tasks/register", payload })).statusCode, 400);
});

test("new MCP schemas validate", () => {
  assert.ok(schemas.post_task.safeParse({ title: "t", brief: "b", rubric: "r", reward: 5 }).success);
  assert.ok(!schemas.post_task.safeParse({ title: "t", brief: "b", rubric: "r", reward: 0 }).success);
  assert.ok(schemas.award_task.safeParse({ taskId: "3", agent: "0x" + "a".repeat(40) }).success);
  assert.ok(!schemas.award_task.safeParse({ taskId: "3", agent: "bob" }).success);
});
