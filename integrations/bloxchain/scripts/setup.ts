import { writeFileSync } from "node:fs";
import { getOfficialAddress, getOfficialBasicMint, basicFactorySendGasLimit } from "@bloxchain/sdk";
import type { Address } from "viem";
import { addressLink, chain, client, deploymentsPath, network, txLink, wallet } from "../src/env.ts";
import { provision } from "../src/provision.ts";

const recovery = process.env.BLOX_RECOVERY_ADDRESS as Address | undefined;
if (!recovery) throw new Error("BLOX_RECOVERY_ADDRESS is not set");

const deployment = await provision(
  client,
  chain,
  {
    owner: wallet("BLOX_OWNER_KEY"),
    broadcaster: wallet("BLOX_BROADCASTER_KEY"),
    agent: wallet("BLOX_AGENT_KEY"),
    riskOfficer: wallet("BLOX_RISK_OFFICER_KEY"),
  },
  recovery,
  {
    factory: getOfficialBasicMint(network).factory,
    sendGas: basicFactorySendGasLimit(network),
    guardDefs: getOfficialAddress(network, "GuardControllerDefinitions"),
    rbacDefs: getOfficialAddress(network, "RuntimeRBACDefinitions"),
  },
);

writeFileSync(deploymentsPath, `${JSON.stringify({ network: network.network, ...deployment }, null, 2)}\n`);
console.log(`governed account  ${addressLink(deployment.account)}`);
console.log(`payout desk       ${addressLink(deployment.desk)}`);
console.log(`rogue desk        ${addressLink(deployment.rogueDesk)}`);
console.log(`tUSDC             ${addressLink(deployment.usdc)}`);
for (const [name, hash] of Object.entries(deployment.txs)) console.log(`${name.padEnd(17)} ${txLink(hash)}`);
