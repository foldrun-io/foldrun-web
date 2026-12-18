import assert from "node:assert/strict";
import test from "node:test";
import { shortViewerTime, subscribeToViewerClock } from "@/components/viewer-time";

test("short dates show time only today and the year only outside the viewer's current year", () => {
  const now = new Date("2026-12-31T14:00:00Z");
  const format = (iso: string) => shortViewerTime(new Date(iso), now, "en-GB", "Australia/Sydney");
  assert.equal(format("2026-12-31T14:30:22Z"), "01:30");
  assert.equal(format("2026-12-31T12:00:00Z"), "31 Dec 2026");
  assert.equal(format("2027-01-25T00:00:00Z"), "25 Jan");
});

test("Persian short dates use Persian digits and the Jalali year boundary", () => {
  const now = new Date("2026-12-18T00:00:00Z");
  const format = (iso: string) => shortViewerTime(new Date(iso), now, "fa-IR-u-ca-persian", "Asia/Tehran");
  assert.equal(format("2026-12-25T00:00:00Z"), "۴ دی");
  assert.equal(format("2027-01-01T00:00:00Z"), "۱۱ دی");
  assert.match(format("2027-04-25T00:00:00Z"), /۱۴۰۶/);
});

test("short dates use the browser zone when the saved zone is unsupported", () => {
  const date = new Date("2026-12-25T00:00:00Z");
  const now = new Date("2026-12-18T00:00:00Z");
  const locale = "fa-IR-u-ca-persian";
  const browserLabel = shortViewerTime(date, now, locale);
  assert.match(browserLabel, /[۰-۹]/);
  assert.equal(shortViewerTime(date, now, locale, "Unsupported/Zone"), browserLabel);
});

test("the viewer clock rechecks short labels at midnight and stops on unsubscribe", (t) => {
  const documentEvents = new EventTarget();
  const globals = globalThis as { document?: unknown };
  globals.document = documentEvents;
  t.after(() => { delete globals.document; });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.parse("2026-12-31T12:59:50Z") });
  const deadline = new Date("2026-12-31T12:30:00Z");
  const label = () => shortViewerTime(deadline, new Date(), "en-GB", "Australia/Sydney");
  const labels = [label()];
  const unsubscribe = subscribeToViewerClock(() => labels.push(label()));

  t.mock.timers.tick(9_999);
  assert.deepEqual(labels, ["23:30"]);
  t.mock.timers.tick(1);
  assert.deepEqual(labels, ["23:30", "31 Dec 2026"]);

  unsubscribe();
  t.mock.timers.tick(60_000);
  documentEvents.dispatchEvent(new Event("visibilitychange"));
  assert.equal(labels.length, 2);
});
