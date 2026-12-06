import { createHash, timingSafeEqual } from "node:crypto";

const digest = (value: string) => createHash("sha256").update(value).digest();

export const authorized = (header: unknown, key: string) =>
  typeof header === "string" && timingSafeEqual(digest(header), digest(key));
