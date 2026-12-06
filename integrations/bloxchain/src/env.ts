import official from "@bloxchain/contracts/official-deployed-addresses.json" with { type: "json" };
import { assertNetworkIsOfficial, resolveOfficialNetwork, type OfficialAddressesFile } from "@bloxchain/sdk";
import { createPublicClient, createWalletClient, http, type Hex, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";

export const chain = baseSepolia;
export const network = resolveOfficialNetwork(official as OfficialAddressesFile, chain.id);
assertNetworkIsOfficial(network);

export const deploymentsPath = new URL("../deployments.json", import.meta.url);
export const txLink = (hash: Hex) => `${network.explorer}/tx/${hash}`;
export const addressLink = (address: string) => `${network.explorer}/address/${address}`;

const transport = http(process.env.BASE_SEPOLIA_RPC_URL || undefined);
export const client = createPublicClient({ chain, transport }) as PublicClient;

export function wallet(name: string) {
  const key = process.env[name];
  if (!key) throw new Error(`${name} is not set`);
  return createWalletClient({ account: privateKeyToAccount(key as Hex), chain, transport });
}
