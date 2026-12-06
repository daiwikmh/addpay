import { keccak256, toUtf8Bytes } from "ethers";

export interface TaskSpec {
  title: string;
  brief: string;
  rubric: string;
}

export const specHashOf = (spec: TaskSpec) =>
  keccak256(toUtf8Bytes(JSON.stringify({ title: spec.title, brief: spec.brief, rubric: spec.rubric })));

export const hashText = (text: string) => keccak256(toUtf8Bytes(text));

export const registrationMessage = (r: TaskSpec & { taskId: number; chainId: number; issuedAt: number; nonce: string }) =>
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

export const resultMessage = (taskId: number, chainId: number, issuedAt: number) =>
  ["sealwork.result.v1", `taskId:${taskId}`, `chainId:${chainId}`, `issuedAt:${issuedAt}`].join("\n");
