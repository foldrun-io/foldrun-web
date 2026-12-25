// How an amount is written. One sign, never two, and zero is not a payment.

import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { usd, signedUsd, moneyAt, moneyShortAt } from "../components/money.ts";
import { LocaleContext } from "@/i18n/locale-context";
import "@/i18n/persian";

test("usd carries the minus itself", () => {
  assert.equal(usd(-0.42), "−$0.42");
  assert.equal(usd(0), "$0.00");
  assert.equal(usd(1234.5), "$1,234.50");
});

test("signedUsd never doubles the sign, and never credits a zero", () => {
  // The statement printed "−−$0.18" for weeks: usd() already renders the
  // minus and the row prefixed its own.
  assert.equal(signedUsd(-0.18), "−$0.18");
  assert.equal(signedUsd(-365.25), "−$365.25");
  assert.ok(!signedUsd(-1).includes("−−"), "two minus signs is never right");

  // A waived run is zero, and zero is not money arriving. It rendered as
  // "+$0.00" in credit-green, which said a payment had been received.
  assert.equal(signedUsd(0), "$0.00");
  assert.ok(!signedUsd(0).startsWith("+"), "zero must not read as a credit");

  // Money coming in is the only case that earns a plus.
  assert.equal(signedUsd(50), "+$50.00");
  assert.equal(signedUsd(1234.5), "+$1,234.50");
});

test("credits come from the console's rate, never a rate written in the code (FOL-669)", () => {
  // At the rate the console sets (billing.credits_per_usd).
  assert.equal(moneyAt(1, 100), "100 credits");
  assert.equal(moneyAt(0.01, 100), "1 credit");
  assert.equal(moneyAt(-3.65, 100), "−365 credits");
  // Another rate changes every figure: nothing assumes one cent.
  assert.equal(moneyAt(1, 50), "50 credits");
  assert.equal(moneyShortAt(250, 100), "25.0k credits");
  assert.equal(moneyShortAt(8.4, 100), "840 credits");
  assert.equal(moneyShortAt(12.3, 1000), "12.3k credits");
  // No rate set: dollars, not credits at a guessed rate.
  assert.equal(moneyAt(2.4, null), "$2.40");
  assert.equal(moneyShortAt(142, null), "$142");
  assert.equal(moneyShortAt(-1.5, undefined), "−$1.50");
});

test("usdDp: the decimals change, the sign and commas do not (what one run cost has four)", async () => {
  const { usdDp } = await import("../components/money.ts");
  assert.equal(usdDp(0.0123, 4), "$0.0123");
  assert.equal(usdDp(1234.5, 4), "$1,234.5000");
  assert.equal(usdDp(-1.2, 2), "−$1.20");
  assert.equal(usdDp(-1234.5, 3), "−$1,234.500");
  assert.equal(usdDp(5, 0), "$5");
});

test("a negative that rounds to zero has no minus sign", () => {
  assert.equal(usd(-0.001), "$0.00");
  assert.equal(usd(-0), "$0.00");
  assert.equal(usd(-0.005), "−$0.01");
});

test("Persian credits display unsigned zero after rounding", () => {
  const Amount = ({ usd, tenths }: { usd: number; tenths: boolean }) => moneyAt(usd, 100, { tenths });
  const format = (usd: number, tenths = false) => renderToStaticMarkup(
    createElement(LocaleContext, { value: "fa" }, createElement(Amount, { usd, tenths })),
  );
  assert.equal(format(-0.001), "۰ اعتبار");
  assert.equal(format(-0.0001, true), "۰ اعتبار");
  assert.match(format(-0.01), /−۱ اعتبار/);
});

test("moneyAt with tenths and dp: a step's share in credits at the console's rate, a tenth kept under ten; dollars without one (FOL-660)", () => {
  assert.equal(moneyAt(11.56, 100, { dp: 4, tenths: true }), "1,156 credits");
  assert.equal(moneyAt(0.004, 100, { dp: 4, tenths: true }), "0.4 credits");
  assert.equal(moneyAt(0.004, 100), "0 credits", "without tenths, whole credits as before");
  assert.equal(moneyAt(8.76, null, { dp: 4, tenths: true }), "$8.7600");
});

test("the balance badge writes Persian digits on a Persian page", () => {
  const Badge = ({ n }: { n: number }) => createElement("b", null, moneyShortAt(n, 100));
  const fa = (n: number) => renderToStaticMarkup(createElement(LocaleContext.Provider, { value: "fa" }, createElement(Badge, { n })));
  assert.match(fa(61), /۶٬۱۰۰/);
  assert.match(fa(250), /۲۵٫۰/);
  assert.doesNotMatch(fa(61) + fa(250), /[0-9]/);
});
