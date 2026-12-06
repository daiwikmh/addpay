import { readProfile } from "../src/ens";

const name = process.argv[2];
if (!name) throw new Error("usage: pnpm read <name>");
console.log(JSON.stringify({ name, ...(await readProfile(name)) }, null, 2));
