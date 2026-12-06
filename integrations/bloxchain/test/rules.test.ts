import { test } from "node:test";
import assert from "node:assert/strict";
import { GUARD_CONTROLLER_FUNCTION_SELECTORS as GC, GuardConfigActionType, RoleConfigActionType, TxAction } from "@bloxchain/sdk";
import { decodeAbiParameters, type PublicClient } from "viem";
import { compile } from "../src/contracts.ts";
import {
  AGENT_ROLE, FUNCTIONS, GRANTS, RISK_OFFICER_ROLE, SUPPORTED_ACTIONS, USDC, WITHDRAW_LIMIT,
  guardActions, isAllowlisted, toUnits, withdrawalVerdict, roleActions, selector, type Fn,
} from "../src/rules.ts";

const client = {} as PublicClient;
const defs = "0x0000000000000000000000000000000000000001";
const desk = "0x00000000000000000000000000000000000000d5";
const META_SIGN = [TxAction.SIGN_META_REQUEST_AND_APPROVE, TxAction.SIGN_META_APPROVE, TxAction.SIGN_META_CANCEL] as number[];
const META_EXEC = [TxAction.EXECUTE_META_REQUEST_AND_APPROVE, TxAction.EXECUTE_META_APPROVE, TxAction.EXECUTE_META_CANCEL] as number[];
const grantsOf = (role: string, sel: string) => GRANTS.filter((g) => g.role === role && g.selector === sel).flatMap((g) => g.actions);

test("agent can only request; it never approves, cancels or submits", () => {
  const agentActions = GRANTS.filter((g) => g.role === AGENT_ROLE).flatMap((g) => g.actions);
  assert.deepEqual([...new Set(agentActions)].sort(), [TxAction.EXECUTE_TIME_DELAY_REQUEST, TxAction.SIGN_META_REQUEST_AND_APPROVE].sort());
});

test("agent cannot approve or cancel timelocked executions", () => {
  assert.deepEqual(grantsOf(AGENT_ROLE, GC.APPROVE_TIMELOCK_EXECUTION_META_SELECTOR), []);
  assert.deepEqual(grantsOf(AGENT_ROLE, GC.CANCEL_TIMELOCK_EXECUTION_SELECTOR), []);
});

test("no grant holds both halves of a meta-transaction", () => {
  for (const g of GRANTS) {
    const a = g.actions as number[];
    assert.ok(!(a.some((x) => META_SIGN.includes(x)) && a.some((x) => META_EXEC.includes(x))), g.selector);
  }
});

test("every desk grant is a subset of the registered actions", () => {
  for (const fn of Object.keys(FUNCTIONS) as Fn[]) {
    for (const g of GRANTS.filter((x) => x.selector === selector(fn))) {
      for (const a of g.actions) assert.ok(SUPPORTED_ACTIONS[fn].includes(a), `${fn} ${a}`);
    }
  }
});

test("guard batch registers every selector and allowlists only the desk", () => {
  const actions = guardActions(client, defs, desk);
  assert.equal(actions.filter((a) => a.actionType === GuardConfigActionType.REGISTER_FUNCTION).length, Object.keys(FUNCTIONS).length);
  const whitelisted = actions
    .filter((a) => a.actionType === GuardConfigActionType.ADD_TARGET_TO_WHITELIST)
    .map((a) => decodeAbiParameters([{ type: "bytes4" }, { type: "address" }], a.data));
  assert.deepEqual(whitelisted.map(([, t]) => t.toLowerCase()), Object.keys(FUNCTIONS).map(() => desk));
  assert.deepEqual(whitelisted.map(([s]) => s).sort(), (Object.keys(FUNCTIONS) as Fn[]).map(selector).sort());
});

test("role batch creates roles before wallets and grants", () => {
  const types = roleActions(client, defs, desk, desk).map((a) => a.actionType);
  assert.deepEqual(types.slice(0, 4), [
    RoleConfigActionType.CREATE_ROLE, RoleConfigActionType.CREATE_ROLE, RoleConfigActionType.ADD_WALLET, RoleConfigActionType.ADD_WALLET,
  ]);
  assert.equal(types.length, 4 + GRANTS.length);
});

test("PayoutDesk compiles and exposes the governed selectors", () => {
  const { PayoutDesk, TestUSDC } = compile();
  assert.ok(TestUSDC.bytecode.length > 2);
  const names = PayoutDesk.abi.filter((x) => x.type === "function").map((x) => (x as { name: string }).name);
  for (const fn of Object.keys(FUNCTIONS)) assert.ok(names.includes(fn), fn);
});

test("withdrawals up to 500 tUSDC are allowed, above held, empty rejected", () => {
  assert.equal(WITHDRAW_LIMIT, 500n * USDC);
  assert.equal(withdrawalVerdict(toUnits(500)), "allowed");
  assert.equal(withdrawalVerdict(toUnits(500.01)), "held");
  assert.equal(withdrawalVerdict(toUnits(0)), "rejected");
  assert.equal(withdrawalVerdict(toUnits(-5)), "rejected");
  assert.equal(withdrawalVerdict(toUnits(Number.NaN)), "rejected");
});

test("only desk functions on the desk are allowlisted", () => {
  assert.ok(isAllowlisted(desk, "withdraw", desk));
  assert.ok(!isAllowlisted(desk, "transfer", desk));
  assert.ok(!isAllowlisted("0x00000000000000000000000000000000000000ff", "withdraw", desk));
});

test("agent cannot approve or cancel withdrawals; risk officer holds them", () => {
  assert.deepEqual(grantsOf(AGENT_ROLE, selector("withdraw")), [TxAction.SIGN_META_REQUEST_AND_APPROVE]);
  assert.deepEqual(grantsOf(AGENT_ROLE, selector("withdrawLarge")), [TxAction.EXECUTE_TIME_DELAY_REQUEST]);
  assert.deepEqual(grantsOf(RISK_OFFICER_ROLE, selector("withdrawLarge")), [TxAction.SIGN_META_APPROVE, TxAction.EXECUTE_TIME_DELAY_CANCEL]);
});
