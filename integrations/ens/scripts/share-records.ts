import { isAddress, type Address } from "viem";
import { shareRecords } from "../src/ens";

const [grantee, ...keys] = process.argv.slice(2);
if (!grantee || !isAddress(grantee) || keys.length === 0) {
  console.error("usage: pnpm share-records <grantee-address> <record-key> [record-key ...]");
  process.exit(1);
}
console.log(JSON.stringify(await shareRecords(grantee as Address, keys)));
