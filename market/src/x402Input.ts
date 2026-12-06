import { x402Client, x402HTTPClient } from "@x402/core/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { PrivateKey, createClientHederaSigner } from "@x402/hedera";
import { unitOf } from "./assets";
import { isExternal, type NewEntry } from "./ledger";
import { createSpendCap } from "./spend";

const MAX_CHARS = 2000;
const TIMEOUT_MS = 20_000;

export interface InputAgent {
  name: string;
  accountId: string;
  key: string;
}

interface Deps {
  url: string;
  asset: string;
  network: `${string}:${string}`;
  perPayment: string;
  dailyCap: number;
  agents: InputAgent[];
  controlled: Set<string>;
  spentToday: (agent: string) => number;
  record: (entry: NewEntry) => Promise<boolean>;
  warn: (message: string) => void;
}

export function createInputBuyer(deps: Deps) {
  const lanes = new Map<string, ReturnType<typeof lane>>();

  const lane = (agent: InputAgent) => {
    const cap = createSpendCap(deps.dailyCap, deps.spentToday(agent.name));
    const reserved = new Map<string, { amount: number; payTo: string }>();
    let current = "";
    const signer = createClientHederaSigner(agent.accountId, PrivateKey.fromStringECDSA(agent.key), { network: deps.network });
    const client = new x402Client()
      .register("hedera:*", new ExactHederaScheme(signer))
      .setSpendControls({ allowedAssets: [{ network: deps.network, asset: deps.asset, maxAmountPerPayment: deps.perPayment }] })
      .onBeforePaymentCreation(async ({ selectedRequirements }) => {
        const amount = Number(selectedRequirements.amount);
        if (!cap.reserve(current, amount)) return { abort: true, reason: "daily x402 spend cap reached" };
        reserved.set(current, { amount, payTo: selectedRequirements.payTo });
      });
    const pay = wrapFetchWithPayment(fetch, client);
    const http = new x402HTTPClient(client);
    let tail: Promise<unknown> = Promise.resolve();

    const once = async (id: string): Promise<string | null> => {
      current = id;
      let booked = false;
      try {
        const res = await pay(deps.url, { method: "GET", signal: AbortSignal.timeout(TIMEOUT_MS) });
        const held = reserved.get(id);
        const settled = res.headers.get("PAYMENT-RESPONSE") ? http.getPaymentSettleResponse((name) => res.headers.get(name)) : null;
        if (held && held.amount > 0 && settled?.success) {
          booked = true;
          cap.confirm(id);
          await deps.record({
            id: `cost:x402:${settled.transaction || id}`,
            agent: agent.name,
            kind: "cost",
            source: "x402-purchase",
            ...unitOf(deps.asset, held.amount),
            counterparty: held.payTo,
            external: isExternal(held.payTo, deps.controlled),
            tx: settled.transaction || null,
            note: `x402 input from ${new URL(deps.url).host}`,
          });
        }
        if (!res.ok) throw new Error(`input ${res.status}`);
        return (await res.text()).slice(0, MAX_CHARS);
      } catch (error) {
        deps.warn(`x402 input ${agent.name}: ${error instanceof Error ? error.message : String(error)}`);
        return null;
      } finally {
        if (!booked) cap.release(id);
        reserved.delete(id);
      }
    };

    return {
      cap,
      run: (): Promise<string | null> => {
        const next = tail.then(() => once(crypto.randomUUID()));
        tail = next.catch(() => undefined);
        return next;
      },
    };
  };

  return {
    fetchFor: (name: string): Promise<string | null> => {
      const agent = deps.agents.find((a) => a.name === name);
      if (!agent) return Promise.resolve(null);
      let l = lanes.get(name);
      if (!l) lanes.set(name, (l = lane(agent)));
      return l.run();
    },
    spent: (name: string) => lanes.get(name)?.cap.spent() ?? 0,
  };
}

export type InputBuyer = ReturnType<typeof createInputBuyer>;
