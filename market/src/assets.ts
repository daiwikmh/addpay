import { HEDERA_TESTNET_USDC } from "@x402/hedera";

export const HBAR = "0.0.0";

export const unitOf = (asset: string, atomic: number) => {
  if (asset === HBAR) return { amount: atomic / 1e8, unit: "HBAR" };
  if (asset === HEDERA_TESTNET_USDC) return { amount: atomic / 1e6, unit: "USDC" };
  return { amount: atomic / 10 ** Number(process.env.X402_ASSET_DECIMALS || 6), unit: asset };
};

export const toAtomic = (asset: string, amount: number) => {
  if (asset === HBAR) return Math.round(amount * 1e8);
  if (asset === HEDERA_TESTNET_USDC) return Math.round(amount * 1e6);
  return Math.round(amount * 10 ** Number(process.env.X402_ASSET_DECIMALS || 6));
};
