import { test } from "node:test";
import assert from "node:assert/strict";
import { isHeld, restoreHeld } from "../src/payouts.ts";

test("restoreHeld repopulates held membership", () => {
  assert.equal(isHeld("41"), false);
  restoreHeld(["41", "42"]);
  assert.equal(isHeld("41"), true);
  assert.equal(isHeld("42"), true);
  assert.equal(isHeld("43"), false);
});
