import { keccak256, toUtf8Bytes, verifyMessage } from "ethers";
import { specHashOf } from "./meta";

export const WINDOW_SECS = 300;

export interface Registration {
  taskId: number;
  title: string;
  brief: string;
  rubric: string;
  requester: string;
  chainId: number;
  issuedAt: number;
  nonce: string;
  signature: string;
}

export const hashText = (text: string) => keccak256(toUtf8Bytes(text));

export const registrationMessage = (r: Pick<Registration, "taskId" | "title" | "brief" | "rubric" | "chainId" | "issuedAt" | "nonce">) =>
  [
    "sealwork.register.v1",
    `specHash:${specHashOf(r)}`,
    `titleHash:${hashText(r.title)}`,
    `rubricHash:${hashText(r.rubric)}`,
    `taskId:${r.taskId}`,
    `chainId:${r.chainId}`,
    `issuedAt:${r.issuedAt}`,
    `nonce:${r.nonce}`,
  ].join("\n");

export type Verdict = { ok: true; signer: string } | { ok: false; error: string };

export function verifyRegistration(r: Registration, chainId: number, now: number, seen: Set<string>): Verdict {
  if (r.chainId !== chainId) return { ok: false, error: "wrong chain id" };
  if (!/^0x[0-9a-fA-F]{16,64}$/.test(r.nonce)) return { ok: false, error: "nonce must be 8-32 bytes hex" };
  if (Math.abs(now - r.issuedAt) > WINDOW_SECS) return { ok: false, error: "registration expired" };
  let signer: string;
  try {
    signer = verifyMessage(registrationMessage(r), r.signature);
  } catch {
    return { ok: false, error: "bad signature" };
  }
  if (signer.toLowerCase() !== r.requester.toLowerCase()) return { ok: false, error: "signer is not the requester" };
  const key = `${signer.toLowerCase()}:${r.nonce.toLowerCase()}`;
  if (seen.has(key)) return { ok: false, error: "nonce already used" };
  seen.add(key);
  return { ok: true, signer };
}

export const rateLimiter = (max: number, windowMs: number, clock: () => number = Date.now) => {
  const hits = new Map<string, number[]>();
  return (key: string) => {
    const now = clock();
    const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= max) {
      hits.set(key, recent);
      return false;
    }
    recent.push(now);
    hits.set(key, recent);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k);
    return true;
  };
};

export async function signRegistration(
  signer: { address: string; signMessage: (message: string) => Promise<string> },
  spec: { title: string; brief: string; rubric: string },
  taskId: number,
  chainId: number,
  issuedAt: number,
  nonce: string,
): Promise<Registration> {
  const fields = { ...spec, taskId, chainId, issuedAt, nonce };
  return { ...fields, requester: signer.address, signature: await signer.signMessage(registrationMessage(fields)) };
}
