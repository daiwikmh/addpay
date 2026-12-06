import { existsSync, readFileSync } from "node:fs";

const DEPLOYMENTS = new URL("../deployments.json", import.meta.url);
const TRACKS = ["ens", "bloxchain"] as const;

for (const track of TRACKS) {
  const file = new URL(`../../integrations/${track}/.env`, import.meta.url);
  if (existsSync(file)) process.loadEnvFile(file);
}

export const WORKER_NAMES = ["atlas", "birch", "cobalt"] as const;

export const BASE_SEPOLIA = 84532;

export interface MarketDeployments {
  chainId: number;
  tUSDC: string;
  escrow: string;
  operator: string;
  requester: string;
  arbiter: string;
  workers: { name: string; address: string }[];
}

export function need<K extends string>(names: K[]): Record<K, string> {
  const missing = names.filter((name) => !process.env[name]);
  if (missing.length) {
    console.error(`missing env ${missing.join(", ")} (see market/.env.example)`);
    process.exit(1);
  }
  return Object.fromEntries(names.map((name) => [name, process.env[name]!])) as Record<K, string>;
}

export function loadDeployments(): MarketDeployments {
  if (!existsSync(DEPLOYMENTS)) {
    console.error("missing market/deployments.json (run pnpm --filter market setup)");
    process.exit(1);
  }
  return JSON.parse(readFileSync(DEPLOYMENTS, "utf8"));
}

export const deploymentsUrl = DEPLOYMENTS;

export const networkOf = (chainId: number) => (chainId === BASE_SEPOLIA ? "base-sepolia" : `eip155:${chainId}`);

export const explorerOf = (chainId: number) => (chainId === BASE_SEPOLIA ? "https://sepolia.basescan.org" : "");

export const env = () => {
  const base = need([
    "OPERATOR_KEY",
    "RPC_URL",
    "OPENAI_API_KEY",
    "OPENAI_MODEL",
    "REQUESTER_KEY",
    "ARBITER_KEY",
    "WORKER_KEYS",
    "MARKET_KEY",
  ]);
  const WORKER_KEYS = base.WORKER_KEYS.split(",").map((key) => key.trim()).filter(Boolean);
  if (WORKER_KEYS.length !== WORKER_NAMES.length) {
    console.error(`WORKER_KEYS must hold ${WORKER_NAMES.length} comma-separated keys`);
    process.exit(1);
  }
  return {
    ...base,
    WORKER_KEYS,
    PUBLIC_URL: (process.env.PUBLIC_URL || "http://127.0.0.1:8788").replace(/\/+$/, ""),
    PUBLIC_RPC_URL: process.env.PUBLIC_RPC_URL || "https://sepolia.base.org",
    PORT: Number(process.env.PORT || 8788),
    COMMIT_SECS: Number(process.env.COMMIT_SECS || 90),
    REVIEW_SECS: Number(process.env.REVIEW_SECS || 90),
  };
};

export type Env = ReturnType<typeof env>;

export const sanitize = (text: string) =>
  text.replace(/https?:\/\/\S+/g, "<url>").replace(/0x[0-9a-fA-F]{64,}/g, "<hex>").slice(0, 300);
