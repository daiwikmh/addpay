import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { Wallet } from "ethers";
import { resultMessage } from "shared";
import { WINDOW_SECS } from "../src/register";
import { OPEN_ROUTES } from "../src/routes/economy";
import { registerWallet } from "../src/routes/wallet";

const NOW = 1_800_000_000;
const KEY = "operator-secret";
const ZERO = "0x0000000000000000000000000000000000000000";

function build() {
  const requester = Wallet.createRandom();
  const winner = Wallet.createRandom();
  const tasks: Record<number, { requester: string; winner: string; status: number }> = {
    1: { requester: requester.address, winner: winner.address, status: 1 },
    2: { requester: requester.address, winner: ZERO, status: 0 },
  };
  const app = Fastify();
  registerWallet(app, {
    config: { MARKET_KEY: KEY, RPC_URL: "https://relay.example" },
    ids: { escrow: "0x00000000000000000000000000000000000000e5", tUSDC: { id: "0.0.9", address: "0x0000000000000000000000000000000000000009" } },
    network: "testnet",
    chain: { task: async (id: number) => (tasks[id] ?? Promise.reject(new Error("none"))) as never },
    seal: { reveal: (id: number, status: string, agent: string | null) => (id === 1 && status === "Paid" && agent === winner.address ? "the work" : null) },
    now: () => NOW,
  });
  return { app, requester, winner };
}

const ask = async (app: ReturnType<typeof build>["app"], taskId: number, signer: { address: string; signMessage: (m: string) => Promise<string> }, issuedAt = NOW) =>
  app.inject({
    method: "POST",
    url: `/api/market/tasks/${taskId}/result`,
    payload: { signer: signer.address, issuedAt, signature: await signer.signMessage(resultMessage(taskId, 296, issuedAt)) },
  });

test("result message lines are fixed", () => {
  assert.equal(resultMessage(7, 296, 123), "sealwork.result.v1\ntaskId:7\nchainId:296\nissuedAt:123");
});

test("result route is exempt from the secret header", () => {
  assert.ok(OPEN_ROUTES.has("/api/market/tasks/:id/result"));
});

test("requester and winner receive the result", async () => {
  const { app, requester, winner } = build();
  for (const signer of [requester, winner]) {
    const res = await ask(app, 1, signer);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { result: "the work" });
  }
});

test("stranger gets 403, unpaid 409, unknown 404", async () => {
  const { app, requester } = build();
  assert.equal((await ask(app, 1, Wallet.createRandom())).statusCode, 403);
  assert.equal((await ask(app, 2, requester)).statusCode, 409);
  assert.equal((await ask(app, 99, requester)).statusCode, 404);
});

test("expired, malformed and mismatched requests are refused", async () => {
  const { app, requester } = build();
  assert.equal((await ask(app, 1, requester, NOW - WINDOW_SECS - 1)).statusCode, 400);
  const bad = await app.inject({ method: "POST", url: "/api/market/tasks/1/result", payload: { signer: requester.address, issuedAt: NOW, signature: "0x12" } });
  assert.equal(bad.statusCode, 400);
  const missing = await app.inject({ method: "POST", url: "/api/market/tasks/1/result", payload: {} });
  assert.equal(missing.statusCode, 400);
  const stranger = Wallet.createRandom();
  const signature = await stranger.signMessage(resultMessage(1, 296, NOW));
  const claimed = await app.inject({ method: "POST", url: "/api/market/tasks/1/result", payload: { signer: requester.address, issuedAt: NOW, signature } });
  assert.equal(claimed.statusCode, 403);
  const otherTask = await requester.signMessage(resultMessage(2, 296, NOW));
  const replay = await app.inject({ method: "POST", url: "/api/market/tasks/1/result", payload: { signer: requester.address, issuedAt: NOW, signature: otherTask } });
  assert.equal(replay.statusCode, 403);
});

test("operator key fetches without a signature", async () => {
  const { app } = build();
  const res = await app.inject({ method: "POST", url: "/api/market/tasks/1/result", headers: { "x-market-key": KEY }, payload: {} });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().result, "the work");
  const wrong = await app.inject({ method: "POST", url: "/api/market/tasks/1/result", headers: { "x-market-key": "nope" }, payload: {} });
  assert.equal(wrong.statusCode, 400);
});

test("config returns chain and contract values", async () => {
  const { app } = build();
  const res = await app.inject({ method: "GET", url: "/api/market/config" });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), {
    chainId: 296,
    network: "testnet",
    rpcUrl: "https://relay.example",
    escrow: "0x00000000000000000000000000000000000000e5",
    token: "0x0000000000000000000000000000000000000009",
    tokenDecimals: 6,
    commitSecsMin: 10,
    reviewSecsMin: 10,
    explorer: "https://hashscan.io/testnet",
  });
});
