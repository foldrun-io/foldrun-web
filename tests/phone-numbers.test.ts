// Numbers to E.164, by brand (FOL-531): CloudAgent takes Iranian mobiles
// however they are typed; foldrun takes any number written with its country code.
import test from "node:test";
import assert from "node:assert/strict";
import { normalisePhone, maskPhone, looksLikePhone } from "../server/phone-numbers.ts";

test("CloudAgent: 09…, 9…, +98, 0098, Persian and Arabic digits, spaces and dashes → +989…", () => {
  for (const raw of ["09121234567", "9121234567", "+989121234567", "00989121234567", "989121234567", "۰۹۱۲ ۱۲۳ ۴۵۶۷", "٠٩١٢-١٢٣-٤٥٦٧", " 0912 123 45 67 ", "(0912) 123-4567"]) {
    assert.equal(normalisePhone(raw, "cloudagent"), "+989121234567", raw);
  }
  for (const raw of ["02112345678", "+14155550101", "0912123456", "091212345678", "", "abc", "0".repeat(60)]) assert.equal(normalisePhone(raw, "cloudagent"), null, raw);
});

test("foldrun: a country code is required; landlines and foreign numbers alike", () => {
  assert.equal(normalisePhone("+1 (415) 555-0101", "foldrun"), "+14155550101");
  assert.equal(normalisePhone("0061 412 345 678", "foldrun"), "+61412345678");
  assert.equal(normalisePhone("+98 912 123 4567", "foldrun"), "+989121234567");
  for (const raw of ["04123456789", "4155550101", "+0123456789", "+1234", "+1234567890123456"]) assert.equal(normalisePhone(raw, "foldrun"), null, raw);
});

test("masked, never whole; looksLikePhone tells a number from an address", () => {
  assert.equal(maskPhone("+989121234567"), "+98912***67");
  assert.doesNotMatch(maskPhone("+14155550101"), /5550101/);
  assert.equal(looksLikePhone("0912 123 4567"), true);
  assert.equal(looksLikePhone("a@b.co"), false);
});
