import { test } from "node:test";
import assert from "node:assert/strict";
import { floorStatus, hedgeSize, monthly, offerBand, repriceBand } from "../src/underwrite";

test("8×H100 base case", () => {
  assert.equal(monthly(8, 2, 0.7), 8064);
  assert.equal(monthly(8, 2 * 0.7, 0.7 * 0.8), 4515.84);
});

test("offer band", () => {
  const band = offerBand(8, 2, 0.7, 50_000);
  assert.equal(band.advance, 27000);
  assert.equal(band.cap, 30240);
  assert.equal(band.holdback.mid, 5000);
  assert.equal(band.maxHoldbackBps, 6500);
  assert.equal(band.stress.length, 4);
});

test("30% index drop reprices to per-loan max", () => {
  const loan = { gpus: 8, holdbackBps: 5000, maxHoldbackBps: 6500 };
  const band = repriceBand(loan, { monthly: 8064, holdbackBps: 5000, index: 2 }, 1.4, 0.7);
  assert.ok(band);
  assert.equal(band.hi, 6500);
  assert.equal(band.lo, 6200);
});

test("small move is a no-op", () => {
  const loan = { gpus: 8, holdbackBps: 5000, maxHoldbackBps: 6500 };
  assert.equal(repriceBand(loan, { monthly: 8064, holdbackBps: 5000, index: 2 }, 1.95, 0.7), null);
});

test("floor status", () => {
  assert.equal(floorStatus(0), "ok");
  assert.equal(floorStatus(30), "stepup");
  assert.equal(floorStatus(90), "default");
});

test("hedge strike sits below the current index", () => {
  const size = hedgeSize(8, 0.7, 14112, 6500, 1.4);
  assert.equal(size.strike, 1.33);
  assert.ok(size.strike < 1.4);
  assert.equal(size.notional, Math.round(size.gpuHours * 1.33));
});
