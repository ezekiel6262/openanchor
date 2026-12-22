import { test } from "node:test";
import assert from "node:assert/strict";
import { toUnits, fromUnits, formatUsdc } from "./amounts.ts";
import { quote, setRates } from "./fx.ts";
import { methodsFromFlags, explainError } from "./types.ts";

test("amount round trip", () => {
  assert.equal(toUnits("200"), 2_000_000_000n);
  assert.equal(toUnits("0.0000001"), 1n);
  assert.equal(fromUnits(2_005_000_000n), "200.5");
  assert.equal(formatUsdc(12_405_000_000n), "1,240.50");
  assert.throws(() => toUnits("1.00000001"));
  assert.throws(() => toUnits("-1"));
});

test("quotes refuse to price without a live rate", () => {
  assert.throws(() => quote("cash_out", "200", "NGN", 50), /No live NGN rate/);
});

test("cash out quote takes the fee from the USDC", () => {
  setRates({ NGN: 1550, KES: 129 });
  const q = quote("cash_out", "200", "NGN", 50);
  assert.equal(q.fee, "1");
  assert.equal(q.local, (199 * 1550).toFixed(2));
});

test("cash in quote adds the fee", () => {
  const q = quote("cash_in", "100", "KES", 100);
  assert.equal(q.fee, "1");
  assert.equal(q.local, (101 * 129).toFixed(2));
});

test("method flags and errors", () => {
  assert.deepEqual(methodsFromFlags(5), ["bank", "cash"]);
  assert.match(explainError(new Error("HostError: Error(Contract, #104)")), /free bond/);
});
