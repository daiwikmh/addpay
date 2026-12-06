import Fastify from "fastify";
import { isAddress } from "ethers";
import type { HeldWithdrawal, MarketState, NewTask, WithdrawResult } from "shared";
import { createChain } from "./chain";
import { cardOf, directoryOf, etagOf, findAgent, ucpProfile, type CardContext } from "./cards";
import { createDirectory } from "./directory";
import { WORKER_NAMES, env, loadDeployments, network, sanitize } from "./env";
import { createLog, hederaClient, submit } from "./hedera";
import type { MarketEventInput } from "./hcs";
import { createIntegrations } from "./integrations";
import { createJudge, createLlm } from "./judge";
import { authorized } from "./auth";
import { commitKey, createMeta, specHashOf } from "./meta";
import { awardBlocker } from "./rules";
import { createSeal, matchesCommit, validSalt, wellFormed } from "./seal";
import { closeStore, connectStore } from "./store";
import { createState } from "./state";
import { createTick } from "./tick";
import { createWithdrawGuard } from "./withdraw";
import { createWorkers } from "./workers";
import { createFleet } from "./fleet";
import { registerFleet } from "./routes/fleet";
import { registerWallet } from "./routes/wallet";
import { createEconomy } from "./economy";
import { HIDDEN_KINDS } from "./ledger";
import { OPEN_ROUTES, registerEconomy } from "./routes/economy";

const config = env();
const ids = loadDeployments();
const client = hederaClient(config);
const chain = createChain(config, ids);
const log = createLog(client, config.MIRROR_URL, ids.topicId);
console.log(`storage: ${(await connectStore()) ? "postgres" : "files"}`);
const seal = createSeal();
const meta = createMeta();
const integrations = await createIntegrations();
const llm = createLlm(config.OPENAI_API_KEY, config.OPENAI_MODEL, (system, usage) => economy.usage(system, usage));
const state = createState({ chain, seal, meta, flags: () => integrations.flags, operator: ids.operator.address });

const emit = (event: MarketEventInput) => log.post(event);

const economy = await createEconomy({ config, ids, chain, meta, client, network: network(), state: state.get });

integrations.restoreHeld(meta.data.held.map((h) => h.id));
const guard = createWithdrawGuard(() => meta.data.held.map((h) => h.agent));

const syncEns = async (agents: string[]) => {
  const view = await state.get();
  for (const address of agents) {
    const agent = view.agents.find((a) => a.address.toLowerCase() === address.toLowerCase());
    if (!agent) continue;
    try {
      const ens = await integrations.syncAgent(agent);
      if (ens) {
        meta.data.ens[address.toLowerCase()] = ens;
        meta.save();
      }
    } catch (error) {
      console.error(`ens sync: ${sanitize(error instanceof Error ? error.message : String(error))}`);
    }
  }
};

const settled = (agents: string[]) => {
  state.invalidate();
  if (!integrations.flags.ens) return;
  syncEns(agents).catch((error) => console.error(`ens sync: ${sanitize(error instanceof Error ? error.message : String(error))}`));
};

const fleet = createFleet({
  chain,
  state,
  meta,
  integrations,
  llm,
  client,
  token: ids.tUSDC.id,
  network: network(),
  context: () => cardContext(),
  seeds: WORKER_NAMES.map((name, i) => ({ name, key: config.WORKER_KEYS[i] })),
});
economy.bindPrompts(fleet.prompt);
const workers = createWorkers({ chain, llm, seal, meta, emit, invalidate: state.invalidate, prompt: fleet.prompt, canCommit: economy.canCommit, context: economy.inputFor });
const tick = createTick({
  chain,
  judge: createJudge(llm),
  seal,
  meta,
  workers,
  emit,
  invalidate: state.invalidate,
  settled,
});

process.on("unhandledRejection", (error) => console.error(`unhandled: ${sanitize(error instanceof Error ? error.message : String(error))}`));
const app = Fastify({ bodyLimit: 64 * 1024 });

class BadRequest extends Error {}

const text = (value: unknown, name: string, max: number) => {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new BadRequest(`${name} must be 1-${max} characters`);
  return value.trim();
};

const num = (value: unknown, lo: number, hi: number, name: string) => {
  const n = Number(value);
  if (value === undefined || value === null || !Number.isFinite(n) || n < lo || n > hi) throw new BadRequest(`${name} must be between ${lo} and ${hi}`);
  return n;
};

const secs = (value: unknown, fallback: number, name: string) =>
  Math.floor(num(value === undefined ? fallback : value, 10, 604_800, name));

const address = (value: unknown, name: string) => {
  if (typeof value !== "string" || !isAddress(value)) throw new BadRequest(`${name} must be an address`);
  return value;
};

const id = (value: unknown) => {
  const n = num(value, 1, 1_000_000, "id");
  if (!Number.isInteger(n)) throw new BadRequest("id must be an integer");
  return n;
};

const body = (req: { body: unknown }) => (req.body ?? {}) as Record<string, unknown>;

app.addHook("onRequest", async (req, reply) => {
  if (req.method !== "POST" || req.routeOptions.url === "/api/market/tasks/:id/seal" || OPEN_ROUTES.has(req.routeOptions.url ?? "")) return;
  if (!authorized(req.headers["x-market-key"], config.MARKET_KEY)) return reply.status(401).send({ error: "unauthorized" });
});

app.setErrorHandler((error, _req, reply) => {
  if (error instanceof BadRequest) return reply.status(400).send({ error: error.message });
  console.error(sanitize(error instanceof Error ? error.message : String(error)));
  reply.status(500).send({ error: "chain or service call failed; see market log" });
});

app.get("/api/market/state", (): Promise<MarketState> => state.get());

app.get("/api/market/log", async () => (await log.read()).filter((e) => !HIDDEN_KINDS.has(e.kind as string)));

const cardContext = (): CardContext => ({
  baseUrl: config.PUBLIC_URL,
  network: network(),
  topicId: ids.topicId,
  registrations: meta.data.registrations,
  profiles: fleet.profiles(),
});

const cached = (req: { headers: Record<string, unknown> }, reply: { header: (k: string, v: string) => unknown; status: (c: number) => { send: (b?: unknown) => unknown }; type: (t: string) => unknown }, value: unknown) => {
  const payload = JSON.stringify(value);
  const tag = etagOf(payload);
  reply.header("cache-control", "public, max-age=60");
  reply.header("etag", tag);
  if (req.headers["if-none-match"] === tag) return reply.status(304).send();
  reply.type("application/json; charset=utf-8");
  return reply.status(200).send(payload);
};

app.get("/.well-known/ucp", async (req, reply) => cached(req, reply, ucpProfile(cardContext(), (await state.get()).agents.length)));

app.get("/.well-known/agents.json", async (req, reply) => {
  const page = Number((req.query as { page?: string }).page ?? 1);
  return cached(req, reply, directoryOf((await state.get()).agents, cardContext(), page));
});

app.get("/api/market/agents/:key/card", async (req, reply) => {
  const key = (req.params as { key: string }).key;
  if (key.length > 100) throw new BadRequest("key must be at most 100 characters");
  const agent = findAgent((await state.get()).agents, key);
  if (!agent) return reply.status(404).send({ error: "unknown agent" });
  return cardOf(agent, cardContext());
});

app.get("/api/market/discovery", () => ({
  baseUrl: config.PUBLIC_URL,
  network: network(),
  topicId: ids.topicId,
  ucp: `${config.PUBLIC_URL}/.well-known/ucp`,
  agents: `${config.PUBLIC_URL}/.well-known/agents.json`,
  tools: ["discover_agents", "get_agent_card"],
}));

app.post("/api/market/tasks", async (req) => {
  const b = body(req) as Partial<Record<keyof NewTask, unknown>>;
  const title = text(b.title, "title", 120);
  const brief = text(b.brief, "brief", 2000);
  const rubric = text(b.rubric, "rubric", 1000);
  const reward = num(b.reward, 0.01, 1_000_000, "reward");
  const commitSecs = secs(b.commitSecs, config.COMMIT_SECS, "commitSecs");
  const reviewSecs = secs(b.reviewSecs, config.REVIEW_SECS, "reviewSecs");
  const now = Math.floor(Date.now() / 1000);
  const specHash = specHashOf({ title, brief, rubric });
  const { id: taskId, hash } = await chain.post(reward, now + commitSecs, now + commitSecs + reviewSecs, specHash);
  meta.task(taskId, { title, brief, rubric, postTx: hash });
  state.invalidate();
  await emit({ v: 1, kind: "posted", taskId, agent: null, detail: `${title} (${reward} tUSDC)`, tx: hash });
  return { id: taskId, tx: hash };
});

app.post("/api/market/tasks/:id/award", async (req, reply) => {
  const taskId = id((req.params as { id: string }).id);
  const agent = address(body(req).agent, "agent");
  const onChain = await chain.task(taskId);
  const committed = onChain.commits.some((c) => c.agent.toLowerCase() === agent.toLowerCase());
  const blocker = awardBlocker(committed && seal.has(taskId, agent), Boolean(meta.data.judgements[commitKey(taskId, agent)]));
  if (blocker) return reply.status(409).send({ error: blocker });
  const tx = await chain.award(taskId, agent);
  meta.task(taskId, { settleTx: tx, byArbiter: false });
  state.invalidate();
  await emit({ v: 1, kind: "awarded", taskId, agent, detail: "requester awarded", tx });
  settled([agent]);
  return { tx, result: seal.peek(taskId, agent) };
});

app.post("/api/market/tasks/:id/seal", async (req, reply) => {
  const taskId = id((req.params as { id: string }).id);
  const b = body(req);
  const agent = address(b.agent, "agent");
  const result = b.result;
  if (typeof result !== "string" || !result.length || result.length > 20_000) throw new BadRequest("result must be 1-20000 characters");
  if (!wellFormed(result)) throw new BadRequest("result must be well-formed text");
  if (!validSalt(b.salt)) throw new BadRequest("salt must be 32 bytes hex");
  const task = await chain.task(taskId);
  const commit = task.commits.find((c) => c.agent.toLowerCase() === agent.toLowerCase());
  if (!commit || !matchesCommit(result, b.salt, commit.hash)) return reply.status(400).send({ error: "hash does not match on-chain commit" });
  const first = !seal.has(taskId, agent);
  seal.put(taskId, agent, { result, salt: b.salt });
  state.invalidate();
  if (first) await emit({ v: 1, kind: "committed", taskId, agent, detail: "result sealed", tx: null });
  return { ok: true };
});

const held = (entry: HeldWithdrawal) => {
  meta.data.held.push(entry);
  meta.save();
};

app.post("/api/market/agents/:address/withdraw", async (req, reply): Promise<WithdrawResult | void> => {
  const agent = address((req.params as { address: string }).address, "address");
  if (!chain.holds(agent)) return reply.status(400).send({ error: "server does not hold this agent key; use the CLI" });
  if (guard.heldFor(agent)) return reply.status(409).send({ error: "agent has a held withdrawal" });
  if (!guard.acquire(agent)) return reply.status(409).send({ error: "withdraw already in progress" });
  try {
    const amount = await chain.claimable(agent);
    if (amount <= 0) return reply.status(409).send({ error: "nothing to withdraw" });
    const routed = await integrations.route(agent, amount);
    if (routed?.status === "rejected") {
      await emit({ v: 1, kind: "held", taskId: null, agent, detail: `rejected: ${routed.reason}`, tx: null });
      return { status: "rejected", tx: null, held: null };
    }
    if (routed?.status === "held") {
      const entry: HeldWithdrawal = { id: routed.txId ?? `${agent}-${Date.now()}`, agent, amount, reason: routed.reason, url: routed.url };
      held(entry);
      await emit({ v: 1, kind: "held", taskId: null, agent, detail: `${amount} tUSDC held: ${routed.reason}`, tx: null });
      return { status: "held", tx: null, held: entry };
    }
    if ((await chain.claimable(agent)) !== amount) return reply.status(409).send({ error: "claimable changed; retry" });
    const tx = await chain.withdraw(agent);
    state.invalidate();
    await emit({ v: 1, kind: "withdrawn", taskId: null, agent, detail: `${amount} tUSDC`, tx });
    return { status: "paid", tx: routed?.txId ?? tx, held: null };
  } finally {
    guard.release(agent);
  }
});

const takeHeld = (heldId: string) => {
  const entry = meta.data.held.find((h) => h.id === heldId);
  if (!entry) throw new BadRequest("unknown held withdrawal");
  return entry;
};

const dropHeld = (heldId: string) => {
  meta.data.held = meta.data.held.filter((h) => h.id !== heldId);
  meta.save();
};

app.post("/api/market/held/:id/approve", async (req, reply) => {
  const heldId = (req.params as { id: string }).id;
  const entry = takeHeld(heldId);
  if (!guard.acquire(entry.agent)) return reply.status(409).send({ error: "withdraw already in progress" });
  try {
    if ((await chain.claimable(entry.agent)) !== entry.amount) return reply.status(409).send({ error: "claimable changed; cancel and retry" });
    const tx = await chain.withdraw(entry.agent);
    let approval = "";
    try {
      approval = await integrations.approveHeld(heldId);
    } catch {
      await emit({ v: 1, kind: "held", taskId: null, agent: entry.agent, detail: "approve failed after payout", tx });
    }
    dropHeld(heldId);
    state.invalidate();
    await emit({ v: 1, kind: "withdrawn", taskId: null, agent: entry.agent, detail: `${entry.amount} tUSDC approved`, tx });
    return { tx: approval || tx };
  } finally {
    guard.release(entry.agent);
  }
});

app.post("/api/market/held/:id/cancel", async (req) => {
  const heldId = (req.params as { id: string }).id;
  takeHeld(heldId);
  await integrations.cancelHeld(heldId);
  dropHeld(heldId);
  return { ok: true };
});

const directory = createDirectory({
  agents: async () => (await state.get()).agents,
  meta,
  post: (message) => submit(client, ids.topicId, message),
  network: network(),
  baseUrl: config.PUBLIC_URL,
});
setInterval(() => void directory.sync(), 30_000).unref();
void directory.sync();

registerEconomy(app, {
  config,
  network: network(),
  economy,
  judge: createJudge(createLlm(config.OPENAI_API_KEY, config.OPENAI_MODEL, (_system, usage) => economy.usageFor(economy.sellerName, usage))),
  chain,
  meta,
  invalidate: state.invalidate,
  emit,
});
economy.start();
registerFleet(app, { fleet, integrations });
registerWallet(app, { config, ids, network: network(), chain, seal });
tick.start();
await app.listen({ port: config.PORT, host: process.env.HOST || "127.0.0.1" });
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, async () => {
    await app.close();
    await closeStore();
    process.exit(0);
  });
console.log(`market on :${config.PORT} (ens ${integrations.flags.ens ? "on" : "off"}, bloxchain ${integrations.flags.bloxchain ? "on" : "off"})`);
