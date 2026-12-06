import { x402ResourceServer, HTTPFacilitatorClient } from "@x402/core/server";
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader } from "@x402/core/http";
import type { PaymentRequired, PaymentRequirements, SettleResponse } from "@x402/core/types";
import { ExactHederaScheme } from "@x402/hedera/exact/server";

export const FACILITATORS: Record<string, string> = {
  "hedera:testnet": "https://api.testnet.blocky402.com",
  "hedera:mainnet": "https://api.blocky402.com",
};

interface Config {
  facilitatorUrl: string;
  network: `${string}:${string}`;
  asset: string;
  decimals: number;
  payTo: string;
}

export type Gate =
  | { status: 402 | 503; headers: Record<string, string>; body: unknown }
  | { status: 200; requirements: PaymentRequirements; payer: string | null; settle: () => Promise<SettleResponse> };

export function createPaywall(config: Config) {
  const server = new x402ResourceServer(new HTTPFacilitatorClient({ url: config.facilitatorUrl }));
  server.register(config.network, new ExactHederaScheme({ defaultAssets: { [config.network]: { asset: config.asset, decimals: config.decimals } } }));
  let ready: Promise<void> | null = null;
  const init = () => (ready ??= server.initialize().catch((error) => {
    ready = null;
    throw error;
  }));

  const challenge = (paymentRequired: PaymentRequired): Gate => ({
    status: 402,
    headers: { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(paymentRequired) },
    body: paymentRequired,
  });

  return {
    gate: async (resource: { url: string; description: string }, header: string | undefined, price: number): Promise<Gate> => {
      try {
        await init();
      } catch {
        return { status: 503, headers: {}, body: { error: "payment facilitator unavailable" } };
      }
      const requirements = await server.buildPaymentRequirements({
        scheme: "exact",
        payTo: config.payTo,
        price: { asset: config.asset, amount: String(price) },
        network: config.network,
      });
      const info = { url: resource.url, description: resource.description, mimeType: "application/json" };
      if (!header) return challenge(await server.createPaymentRequiredResponse(requirements, info));
      let payload;
      try {
        payload = decodePaymentSignatureHeader(header);
      } catch {
        return challenge(await server.createPaymentRequiredResponse(requirements, info, "malformed payment header"));
      }
      const matched = server.findMatchingRequirements(requirements, payload);
      if (!matched) return challenge(await server.createPaymentRequiredResponse(requirements, info, "payment does not match requirements"));
      const verified = await server.verifyPayment(payload, matched);
      if (!verified.isValid) return challenge(await server.createPaymentRequiredResponse(requirements, info, verified.invalidReason ?? "payment invalid"));
      return { status: 200, requirements: matched, payer: verified.payer ?? null, settle: () => server.settlePayment(payload, matched) };
    },
  };
}

export const settleHeader = (settled: SettleResponse) => encodePaymentResponseHeader(settled);

export type Paywall = ReturnType<typeof createPaywall>;
