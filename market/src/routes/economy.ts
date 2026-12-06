import type { FastifyInstance, FastifyReply } from "fastify";
import { isAddress } from "ethers";
import type { Chain } from "../chain";
import type { MarketEventInput } from "../events";
import type { Economy } from "../economy";
import { specHashOf, type MetaStore } from "../meta";
import { rateLimiter, verifyRegistration, type Registration } from "../register";

export const OPEN_ROUTES = new Set(["/api/market/tasks/register", "/api/market/tasks/:id/result"]);

const SEEN_MAX = 10_000;

interface Deps {
  chainId: number;
  economy: Pick<Economy, "view">;
  chain: Pick<Chain, "task">;
  meta: MetaStore;
  invalidate: () => void;
  emit: (event: MarketEventInput) => Promise<number | null>;
}

const field = (value: unknown, max: number) => (typeof value === "string" && value.trim() && value.length <= max ? value.trim() : null);

const reject = (reply: FastifyReply, code: number, error: string) => reply.status(code).send({ error });

export function registerEconomy(app: FastifyInstance, { chainId, economy, chain, meta, invalidate, emit }: Deps) {
  const seen = new Set<string>();
  const byIp = rateLimiter(30, 60_000);
  const bySigner = rateLimiter(10, 60_000);

  app.get("/api/market/ledger", () => economy.view());

  app.post("/api/market/tasks/register", async (req, reply) => {
    if (!byIp(req.ip)) return reject(reply, 429, "rate limited");
    const b = (req.body ?? {}) as Record<string, unknown>;
    const title = field(b.title, 120);
    const brief = field(b.brief, 2000);
    const rubric = field(b.rubric, 1000);
    const taskId = Number(b.taskId);
    const issuedAt = Number(b.issuedAt);
    if (!title || !brief || !rubric) return reject(reply, 400, "title, brief and rubric required");
    if (!Number.isInteger(taskId) || taskId < 1 || !Number.isInteger(issuedAt) || Number(b.chainId) !== chainId) return reject(reply, 400, "taskId, issuedAt and chainId required");
    if (typeof b.requester !== "string" || !isAddress(b.requester) || typeof b.signature !== "string" || typeof b.nonce !== "string") return reject(reply, 400, "requester, nonce and signature required");
    const registration: Registration = { taskId, title, brief, rubric, requester: b.requester, chainId, issuedAt, nonce: b.nonce, signature: b.signature };
    if (seen.size > SEEN_MAX) seen.clear();
    const verdict = verifyRegistration(registration, chainId, Math.floor(Date.now() / 1000), seen);
    if (!verdict.ok) return reject(reply, 401, verdict.error);
    if (!bySigner(verdict.signer.toLowerCase())) return reject(reply, 429, "rate limited");
    const task = await chain.task(taskId).catch(() => null);
    if (!task || task.requester.toLowerCase() !== verdict.signer.toLowerCase()) return reject(reply, 403, "task is not posted on-chain by the signer");
    if (task.specHash.toLowerCase() !== specHashOf({ title, brief, rubric }).toLowerCase()) return reject(reply, 400, "spec does not match the on-chain hash");
    const known = meta.data.tasks[taskId];
    if (known) return specHashOf(known).toLowerCase() === task.specHash.toLowerCase() ? { id: taskId, registered: true } : reject(reply, 409, "task already has a different spec");
    meta.task(taskId, { title, brief, rubric });
    invalidate();
    await emit({ v: 1, kind: "posted", taskId, agent: null, detail: `${title} (${task.reward} tUSDC, external requester)`, tx: null });
    return { id: taskId, registered: true };
  });
}
