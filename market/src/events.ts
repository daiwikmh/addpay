import type { MarketEvent } from "shared";
import { jsonFile } from "./store";

export const MAX_EVENTS = 2000;

export type MarketEventInput = Omit<MarketEvent, "seq" | "at">;

interface EventFile {
  next: number;
  events: MarketEvent[];
}

export function createLog(file = new URL("../data/events.json", import.meta.url), now = () => new Date().toISOString()) {
  const store = jsonFile<EventFile>(file, { next: 1, events: [] });
  const data = store.value;
  return {
    post: async (event: MarketEventInput): Promise<number> => {
      const seq = data.next++;
      data.events.push({ ...event, seq, at: now() });
      if (data.events.length > MAX_EVENTS) data.events.splice(0, data.events.length - MAX_EVENTS);
      store.save();
      return seq;
    },
    read: (): MarketEvent[] => [...data.events].reverse(),
  };
}

export type MarketLog = ReturnType<typeof createLog>;
