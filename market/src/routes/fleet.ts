import type { FastifyInstance, FastifyReply } from "fastify";
import { sanitize } from "../env";
import { FleetError, type Fleet } from "../fleet";
import type { Integrations } from "../integrations";
import { rateLimiter } from "../register";

interface Deps {
  fleet: Fleet;
  integrations: Integrations;
}

const NAME = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

const body = (req: { body: unknown }) => (req.body ?? {}) as Record<string, unknown>;

const run = async (reply: FastifyReply, fn: () => Promise<unknown>) => {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof FleetError) return reply.status(error.status).send({ error: error.message });
    console.error(`fleet: ${sanitize(error instanceof Error ? error.message : String(error))}`);
    return reply.status(500).send({ error: "fleet operation failed; see market log" });
  }
};

export function registerFleet(app: FastifyInstance, { fleet, integrations }: Deps) {
  const resolveLimit = rateLimiter(30, 60_000);

  app.get("/api/market/fleet", () => fleet.view());

  app.get("/api/market/ens/:name", async (req, reply) => {
    if (!resolveLimit(req.ip)) return reply.status(429).send({ error: "rate limited" });
    const name = (req.params as { name: string }).name.toLowerCase();
    if (name.length > 255 || !(NAME.test(name) || ADDRESS.test(name))) return reply.status(400).send({ error: "name must be an ENS name or address" });
    if (!integrations.flags.ens) return reply.status(503).send({ error: "ens integration is off" });
    const agent = await integrations.resolveAgent(name);
    if (!agent) return reply.status(404).send({ error: "name did not resolve to an agent" });
    return agent;
  });

  app.post("/api/market/fleet/spawn", (req, reply) => {
    const b = body(req);
    return run(reply, () => fleet.spawn(String(b.name ?? ""), String(b.prompt ?? ""), (b.skills ?? []) as string[]));
  });

  app.post("/api/market/fleet/retire", (req, reply) => run(reply, () => fleet.retire(String(body(req).name ?? ""))));

  app.post("/api/market/fleet/evolve", (req, reply) => {
    const b = body(req);
    const overrides = typeof b.minTasks === "number" && Number.isInteger(b.minTasks) && b.minTasks >= 1 && b.minTasks <= 100 ? { minTasks: b.minTasks } : {};
    return run(reply, () => fleet.evolve(b.dryRun !== false, overrides));
  });

  app.post("/api/market/fleet/share", (req, reply) => {
    const b = body(req);
    return run(reply, () => fleet.share(String(b.grantee ?? ""), (b.keys ?? []) as string[]));
  });

  app.post("/api/market/fleet/consent", (req, reply) => {
    const b = body(req);
    const valid =
      typeof b.name === "string" &&
      typeof b.account === "string" &&
      ADDRESS.test(b.account) &&
      Number.isInteger(b.chainId) &&
      Number.isInteger(b.expiresAt) &&
      typeof b.signature === "string" &&
      /^0x[0-9a-fA-F]{2,400}$/.test(b.signature);
    if (!valid) return reply.status(400).send({ error: "name, account, chainId, expiresAt, signature required" });
    return run(reply, () =>
      fleet.addConsent(b.name as string, { chainId: b.chainId as number, account: b.account as string, expiresAt: b.expiresAt as number, signature: b.signature as string }),
    );
  });

  const secs = Number(process.env.FLEET_EVOLVE_SECS ?? 0);
  if (secs > 0) {
    setInterval(() => {
      fleet.evolve(false).catch((error) => console.error(`fleet evolve: ${sanitize(error instanceof Error ? error.message : String(error))}`));
    }, secs * 1000).unref();
  }
  if (integrations.flags.ens) {
    fleet.syncAll().catch((error) => console.error(`fleet ens: ${sanitize(error instanceof Error ? error.message : String(error))}`));
  }
}
