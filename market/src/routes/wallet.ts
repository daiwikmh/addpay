import type { FastifyInstance, FastifyReply } from "fastify";
import { ZeroAddress, isAddress, verifyMessage } from "ethers";
import { resultMessage, type MarketConfig } from "shared";
import { authorized } from "../auth";
import type { Chain } from "../chain";
import type { Env, MarketDeployments } from "../env";
import { WINDOW_SECS, rateLimiter } from "../register";
import type { SealStore } from "../seal";
import { CHAIN_IDS } from "./economy";

const MIN_WINDOW_SECS = 10;

interface Deps {
  config: Pick<Env, "MARKET_KEY" | "RPC_URL">;
  ids: Pick<MarketDeployments, "escrow" | "tUSDC">;
  network: string;
  chain: Pick<Chain, "task">;
  seal: Pick<SealStore, "reveal">;
  now?: () => number;
}

const reject = (reply: FastifyReply, code: number, error: string) => reply.status(code).send({ error });

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function registerWallet(app: FastifyInstance, { config, ids, network, chain, seal, now = () => Math.floor(Date.now() / 1000) }: Deps) {
  const chainId = CHAIN_IDS[network] ?? 296;
  const byIp = rateLimiter(30, 60_000);

  app.get("/api/market/config", (): MarketConfig => ({
    chainId,
    network,
    rpcUrl: config.RPC_URL,
    escrow: ids.escrow,
    token: ids.tUSDC.address,
    tokenDecimals: 6,
    commitSecsMin: MIN_WINDOW_SECS,
    reviewSecsMin: MIN_WINDOW_SECS,
    explorer: `https://hashscan.io/${network}`,
  }));

  app.post("/api/market/tasks/:id/result", async (req, reply) => {
    if (!byIp(req.ip)) return reject(reply, 429, "rate limited");
    const taskId = Number((req.params as { id: string }).id);
    if (!Number.isInteger(taskId) || taskId < 1) return reject(reply, 400, "id must be a positive integer");
    const operator = authorized(req.headers["x-market-key"], config.MARKET_KEY);
    const b = (req.body ?? {}) as Record<string, unknown>;
    const issuedAt = Number(b.issuedAt);
    if (!operator && (typeof b.signer !== "string" || !isAddress(b.signer) || typeof b.signature !== "string" || !Number.isInteger(issuedAt)))
      return reject(reply, 400, "signer, issuedAt and signature required");
    if (!operator && Math.abs(now() - issuedAt) > WINDOW_SECS) return reject(reply, 400, "request expired");
    const task = await chain.task(taskId).catch(() => null);
    if (!task || same(task.requester, ZeroAddress)) return reject(reply, 404, "unknown task");
    if (task.status !== 1) return reject(reply, 409, "task is not paid");
    if (!operator) {
      let recovered: string;
      try {
        recovered = verifyMessage(resultMessage(taskId, chainId, issuedAt), b.signature as string);
      } catch {
        return reject(reply, 400, "bad signature");
      }
      if (!same(recovered, b.signer as string) || !(same(recovered, task.requester) || same(recovered, task.winner))) return reject(reply, 403, "signer is not the requester or winner");
    }
    const result = seal.reveal(taskId, "Paid", task.winner);
    if (result === null) return reject(reply, 404, "result not stored");
    return { result };
  });
}
