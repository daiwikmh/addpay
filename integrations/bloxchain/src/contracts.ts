import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import solc from "solc";
import type { Abi, Hex } from "viem";

const require = createRequire(import.meta.url);
const sourceDir = fileURLToPath(new URL("../contracts/", import.meta.url));
const names = ["TestUSDC", "PayoutDesk"] as const;

export type Artifact = { abi: Abi; bytecode: Hex };

export function compile(): Record<(typeof names)[number], Artifact> {
  const input = {
    language: "Solidity",
    sources: Object.fromEntries(
      names.map((n) => [`${n}.sol`, { content: readFileSync(`${sourceDir}${n}.sol`, "utf8") }]),
    ),
    settings: {
      optimizer: { enabled: true, runs: 200 },
      evmVersion: "cancun",
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
    },
  };
  const findImports = (path: string) => ({ contents: readFileSync(require.resolve(path), "utf8") });
  const output = JSON.parse(solc.compile(JSON.stringify(input), { import: findImports }));
  const errors = (output.errors ?? []).filter((e: { severity: string }) => e.severity === "error");
  if (errors.length) throw new Error(errors.map((e: { formattedMessage: string }) => e.formattedMessage).join("\n"));
  return Object.fromEntries(
    names.map((n) => {
      const c = output.contracts[`${n}.sol`][n];
      return [n, { abi: c.abi, bytecode: `0x${c.evm.bytecode.object}` }];
    }),
  ) as Record<(typeof names)[number], Artifact>;
}
