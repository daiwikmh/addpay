import { sepolia } from "viem/chains";
import { CONSENT_SECS, encodeProof, proofKey, signConsent, verifyConsent } from "../src/accounts";

const [name, chain, days] = process.argv.slice(2);
const key = process.env.ACCOUNT_KEY as `0x${string}` | undefined;
if (!name || !chain || !key || !/^0x[0-9a-fA-F]{64}$/.test(key)) {
  console.error("usage: ACCOUNT_KEY=0x<evm private key> pnpm sign-consent <ens-name> <account-chain-id> [days]");
  process.exit(1);
}
const now = Math.floor(Date.now() / 1000);
const expiresAt = now + (days ? Number(days) * 86400 : CONSENT_SECS);
const consent = await signConsent(key, name.toLowerCase(), sepolia.id, { chainId: Number(chain), expiresAt });
const proof = encodeProof(consent.expiresAt, consent.signature);
const check = await verifyConsent(name.toLowerCase(), sepolia.id, consent, proof, now);
if (!check.verified) throw new Error(`self check failed: ${check.reason}`);
console.log(JSON.stringify({ name, ...consent, record: { key: proofKey(consent.chainId, consent.account), value: proof } }, null, 2));
