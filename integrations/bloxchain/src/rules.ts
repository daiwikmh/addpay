import {
  EngineBlox,
  GUARD_CONTROLLER_FUNCTION_SELECTORS as GC,
  GuardConfigActionType,
  RoleConfigActionType,
  TxAction,
  createBitmapFromActions,
  encodeAddFunctionToRole,
  encodeAddTargetToWhitelist,
  encodeAddWallet,
  encodeCreateRole,
  encodeRegisterFunction,
  type GuardConfigAction,
  type RoleConfigAction,
} from "@bloxchain/sdk";
import { keccak256, toBytes, toFunctionSelector, type Address, type Hex, type PublicClient } from "viem";

export const USDC = 1_000_000n;
export const WITHDRAW_LIMIT = 500n * USDC;
export const TIMELOCK_SEC = 86_400n;

export const FUNCTIONS = {
  withdraw: { signature: "withdraw(address,uint256)", operation: "SEALWORK_WITHDRAW" },
  withdrawLarge: { signature: "withdrawLarge(address,uint256)", operation: "SEALWORK_WITHDRAW_LARGE" },
} as const;

export type Fn = keyof typeof FUNCTIONS;
export const selector = (fn: Fn): Hex => toFunctionSelector(FUNCTIONS[fn].signature);
export const operationType = (fn: Fn): Hex => keccak256(toBytes(FUNCTIONS[fn].operation));

export const AGENT_ROLE = keccak256(toBytes("AGENT"));
export const RISK_OFFICER_ROLE = keccak256(toBytes("RISK_OFFICER"));
export const BROADCASTER_ROLE = EngineBlox.BROADCASTER_ROLE as Hex;

const A = TxAction;

export const SUPPORTED_ACTIONS: Record<Fn, TxAction[]> = {
  withdraw: [A.SIGN_META_REQUEST_AND_APPROVE, A.EXECUTE_META_REQUEST_AND_APPROVE],
  withdrawLarge: [A.EXECUTE_TIME_DELAY_REQUEST, A.EXECUTE_TIME_DELAY_CANCEL, A.SIGN_META_APPROVE, A.EXECUTE_META_APPROVE],
};

export type Verdict = "allowed" | "held" | "rejected";

export function withdrawalVerdict(amount: bigint): Verdict {
  if (amount <= 0n) return "rejected";
  return amount <= WITHDRAW_LIMIT ? "allowed" : "held";
}

export function toUnits(amount: number): bigint {
  if (!Number.isFinite(amount) || amount <= 0) return 0n;
  return BigInt(Math.round(amount * Number(USDC)));
}

export function isAllowlisted(target: string, fn: string, desk: string): boolean {
  return fn in FUNCTIONS && target.toLowerCase() === desk.toLowerCase();
}

export type Grant = { role: Hex; selector: Hex; actions: TxAction[] };

export const GRANTS: Grant[] = [
  { role: AGENT_ROLE, selector: GC.REQUEST_AND_APPROVE_EXECUTION_SELECTOR, actions: [A.SIGN_META_REQUEST_AND_APPROVE] },
  { role: AGENT_ROLE, selector: GC.EXECUTE_WITH_TIMELOCK_SELECTOR, actions: [A.EXECUTE_TIME_DELAY_REQUEST] },
  { role: RISK_OFFICER_ROLE, selector: GC.APPROVE_TIMELOCK_EXECUTION_META_SELECTOR, actions: [A.SIGN_META_APPROVE] },
  { role: RISK_OFFICER_ROLE, selector: GC.CANCEL_TIMELOCK_EXECUTION_SELECTOR, actions: [A.EXECUTE_TIME_DELAY_CANCEL] },
  { role: AGENT_ROLE, selector: selector("withdraw"), actions: [A.SIGN_META_REQUEST_AND_APPROVE] },
  { role: AGENT_ROLE, selector: selector("withdrawLarge"), actions: [A.EXECUTE_TIME_DELAY_REQUEST] },
  { role: RISK_OFFICER_ROLE, selector: selector("withdrawLarge"), actions: [A.SIGN_META_APPROVE, A.EXECUTE_TIME_DELAY_CANCEL] },
  { role: BROADCASTER_ROLE, selector: selector("withdraw"), actions: [A.EXECUTE_META_REQUEST_AND_APPROVE] },
  { role: BROADCASTER_ROLE, selector: selector("withdrawLarge"), actions: [A.EXECUTE_META_APPROVE] },
];

export function guardActions(client: PublicClient, defs: Address, desk: Address): GuardConfigAction[] {
  const fns = Object.keys(FUNCTIONS) as Fn[];
  return [
    ...fns.map((fn) => ({
      actionType: GuardConfigActionType.REGISTER_FUNCTION,
      data: encodeRegisterFunction(client, defs, FUNCTIONS[fn].signature, FUNCTIONS[fn].operation, SUPPORTED_ACTIONS[fn]),
    })),
    ...fns.map((fn) => ({
      actionType: GuardConfigActionType.ADD_TARGET_TO_WHITELIST,
      data: encodeAddTargetToWhitelist(client, defs, selector(fn), desk),
    })),
  ];
}

export function roleActions(client: PublicClient, defs: Address, agent: Address, riskOfficer: Address): RoleConfigAction[] {
  return [
    { actionType: RoleConfigActionType.CREATE_ROLE, data: encodeCreateRole(client, defs, "AGENT", 1n) },
    { actionType: RoleConfigActionType.CREATE_ROLE, data: encodeCreateRole(client, defs, "RISK_OFFICER", 1n) },
    { actionType: RoleConfigActionType.ADD_WALLET, data: encodeAddWallet(client, defs, AGENT_ROLE, agent) },
    { actionType: RoleConfigActionType.ADD_WALLET, data: encodeAddWallet(client, defs, RISK_OFFICER_ROLE, riskOfficer) },
    ...GRANTS.map((g) => ({
      actionType: RoleConfigActionType.ADD_FUNCTION_TO_ROLE,
      data: encodeAddFunctionToRole(client, defs, g.role, {
        functionSelector: g.selector,
        grantedActionsBitmap: createBitmapFromActions(g.actions),
      }),
    })),
  ];
}
