import { approveHeld, enabledBlox, routeWithdrawal } from "../src/payouts.ts";

if (!enabledBlox()) throw new Error("set BLOX_* keys and run setup first");
const payee = process.env.BLOX_PAYEE_ADDRESS ?? "0x000000000000000000000000000000000000a9e7";
const small = await routeWithdrawal(payee, 120);
console.log(small.status, small.url);
const large = await routeWithdrawal(payee, 900);
console.log(large.status, large.url);
if (large.txId) console.log("approved", await approveHeld(large.txId));
