import type { Eip1193Provider } from "ethers";
import type { MarketConfig } from "shared";
import { get } from "./api";

declare global {
  interface Window {
    ethereum?: Eip1193Provider;
  }
}

export const NO_WALLET = "No browser wallet found. Install an Ethereum wallet extension (for example MetaMask), then reload this page.";

export function injected(): Eip1193Provider {
  if (!window.ethereum) throw new Error(NO_WALLET);
  return window.ethereum;
}

let config: Promise<MarketConfig> | null = null;

export function marketConfig(): Promise<MarketConfig> {
  config ??= get<MarketConfig>("/config").catch((error) => {
    config = null;
    throw error;
  });
  return config;
}

export async function switchChain(eth: Eip1193Provider, c: MarketConfig) {
  const chainId = `0x${c.chainId.toString(16)}`;
  try {
    await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
  } catch (error) {
    if ((error as { code?: number }).code !== 4902) throw error;
    await eth.request({
      method: "wallet_addEthereumChain",
      params: [{ chainId, chainName: "Base Sepolia", rpcUrls: [c.rpcUrl], nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, blockExplorerUrls: c.explorer ? [c.explorer] : [] }],
    });
  }
}

export function walletError(error: unknown): string {
  const e = error as { code?: unknown; shortMessage?: string; message?: string };
  if (e?.code === 4001 || e?.code === "ACTION_REJECTED") return "Request rejected in the wallet.";
  return e?.shortMessage ?? e?.message ?? String(error);
}
