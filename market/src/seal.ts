import { concat, isHexString, keccak256, randomBytes, hexlify, toUtf8Bytes } from "ethers";
import type { TaskStatus } from "shared";
import { jsonFile } from "./store";

export interface Sealed {
  result: string;
  salt: string;
}

export const newSalt = () => hexlify(randomBytes(32));

export const validSalt = (salt: unknown): salt is string => typeof salt === "string" && isHexString(salt, 32);

export const sealHash = (result: string, salt: string) => keccak256(concat([toUtf8Bytes(result), salt]));

export const wellFormed = (value: string) => {
  try {
    encodeURIComponent(value);
    return true;
  } catch {
    return false;
  }
};

export const matchesCommit = (result: string, salt: string, onChain: string) =>
  sealHash(result, salt).toLowerCase() === onChain.toLowerCase();

const key = (id: number, agent: string) => `${id}:${agent.toLowerCase()}`;

export function createSeal(file = new URL("../data/sealed.json", import.meta.url)) {
  const store = jsonFile<Record<string, Sealed>>(file, {});
  return {
    has: (id: number, agent: string) => key(id, agent) in store.value,
    get: (id: number, agent: string): Sealed | null => store.value[key(id, agent)] ?? null,
    peek: (id: number, agent: string): string | null => store.value[key(id, agent)]?.result ?? null,
    put: (id: number, agent: string, sealed: Sealed) => {
      store.value[key(id, agent)] = sealed;
      store.save();
    },
    reveal: (id: number, status: TaskStatus, winner: string | null): string | null =>
      status === "Paid" && winner ? (store.value[key(id, winner)]?.result ?? null) : null,
  };
}

export type SealStore = ReturnType<typeof createSeal>;
