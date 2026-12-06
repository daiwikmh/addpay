import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeFunctionData } from "viem";
import { ADMIN_SHIFT, ROLE_SET_DATA, ROLE_SET_TEXT, adminOf, canGrant, holds, planShare, shareKeyOf, shareSetter } from "../src/roles";
import { resolverAbi } from "../src/records";

test("admin role is the regular role shifted by 128", () => {
  assert.equal(ADMIN_SHIFT, 128n);
  assert.equal(adminOf(ROLE_SET_TEXT), (1n << 4n) << 128n);
  assert.equal(adminOf(ROLE_SET_TEXT | ROLE_SET_DATA), (1n << 132n) | (1n << 152n));
});

test("holds and canGrant need the admin nybble, not the role", () => {
  assert.equal(holds(ROLE_SET_TEXT, ROLE_SET_TEXT), true);
  assert.equal(canGrant(ROLE_SET_TEXT, ROLE_SET_TEXT), false);
  assert.equal(canGrant(adminOf(ROLE_SET_TEXT), ROLE_SET_TEXT), true);
  assert.equal(canGrant(adminOf(ROLE_SET_TEXT), ROLE_SET_DATA), false);
  assert.equal(canGrant(adminOf(ROLE_SET_TEXT), ROLE_SET_TEXT | ROLE_SET_DATA), false);
});

test("only granted keys are shareable", () => {
  assert.equal(shareKeyOf("sealwork.skills").role, ROLE_SET_TEXT);
  assert.equal(shareKeyOf("payment-preference").role, ROLE_SET_DATA);
  assert.throws(() => shareKeyOf("avatar"));
});

test("setter calldata targets the key", () => {
  const d = decodeFunctionData({ abi: resolverAbi, data: shareSetter("x.eth", shareKeyOf("sealwork.skills")) });
  assert.deepEqual([d.functionName, d.args?.[1]], ["setText", "sealwork.skills"]);
  const e = decodeFunctionData({ abi: resolverAbi, data: shareSetter("x.eth", shareKeyOf("payment-preference")) });
  assert.equal(e.functionName, "setData");
});

test("plan: agent signs with admin, owner otherwise, none if nothing to do", () => {
  const keys = ["sealwork.skills", "description"];
  assert.equal(planShare(keys, {}, adminOf(ROLE_SET_TEXT), true).signer, "agent");
  assert.equal(planShare(keys, {}, 0n, true).signer, "owner");
  assert.equal(planShare(keys, {}, 0n, false).signer, "none");
  assert.equal(planShare(["payment-preference"], {}, adminOf(ROLE_SET_TEXT), true).signer, "owner");
  const done = planShare(keys, { "sealwork.skills": true, description: true }, 0n, true);
  assert.deepEqual([done.signer, done.keys.length], ["none", 0]);
  assert.deepEqual(planShare(keys, { description: true }, 0n, true).keys.map((k) => k.key), ["sealwork.skills"]);
  assert.equal(planShare(["description", "description"], {}, 0n, true).keys.length, 1);
});
