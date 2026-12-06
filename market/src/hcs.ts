import type { MarketEvent } from "shared";

export const MAX_BYTES = 1024;

export type MarketEventInput = Omit<MarketEvent, "seq" | "consensusAt">;

export function fit(event: MarketEventInput): string {
  let detail = event.detail;
  let text = JSON.stringify({ ...event, detail });
  while (Buffer.byteLength(text) > MAX_BYTES && detail.length > 0) {
    detail = detail.slice(0, Math.max(0, detail.length - 20));
    text = JSON.stringify({ ...event, detail });
  }
  if (Buffer.byteLength(text) > MAX_BYTES) throw new Error("event exceeds HCS message size");
  return text;
}
