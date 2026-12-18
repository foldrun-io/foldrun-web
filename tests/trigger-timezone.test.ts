import test from "node:test";
import assert from "node:assert/strict";
import { triggerTimezone, isIntlZone, scheduleZoneOptions } from "../components/trigger-timezone.ts";

import { isTimezone } from "@/lib/clock";

test("an existing schedule retains its frontmatter zone or an absent zone", () => {
  const viewer = "Australia/Sydney";
  assert.equal(triggerTimezone("Asia/Tehran", "schedule", viewer), "Asia/Tehran");
  assert.equal(triggerTimezone(null, "schedule", viewer), "");
  assert.equal(triggerTimezone("Asia/Tehran", "manual", viewer), "Asia/Tehran");
  assert.equal(triggerTimezone(null, "manual", viewer), viewer);
  assert.equal(triggerTimezone(null, "webhook", viewer), viewer);
});

test("new schedules inherit any viewer zone the scheduler accepts", () => {
  for (const zone of ["UTC", "Iran", "Etc/GMT+3", "+03:30", "UTC+3"]) {
    assert.equal(triggerTimezone(null, "manual", zone), zone);
  }
  assert.equal(triggerTimezone(null, "manual", "Mars/Olympus"), "");
});

test("the graph editor preserves a quoted offset when rewriting flow markdown", async () => {
  const { toMarkdown } = await import("../app/dashboard/[workspace]/graph/flow-panel.tsx");
  const { parseFlow } = await import("@/lib/store");
  const flow = parseFlow("digest.md", '---\ntrigger: schedule\nschedule: "0 9 * * *"\ntimezone: "+10:00"\n---\n');
  const rewritten = toMarkdown(flow, []);
  assert.equal(parseFlow("digest.md", rewritten).timezone, "+10:00");
});

test("saved and typed zones remain selectable when absent from the browser list", () => {
  assert.deepEqual(scheduleZoneOptions(["UTC"], isTimezone, "UTC+10", "Asia/Calcutta", "UTC-3:30", "Mars/Olympus"),
    ["", "UTC+10", "Asia/Calcutta", "UTC-3:30", "UTC"]);
});

test("defaults offer the exact typed IANA link or fixed zone even when the list omits it", () => {
  for (const zone of ["Iran", "Etc/GMT+3", "+03:30"]) {
    assert.deepEqual(scheduleZoneOptions(["UTC"], isIntlZone, zone, "Mars/Olympus"), ["", zone, "UTC"]);
  }
});

test("the editor displays saved zones and the scheduler default, and allows saving each", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime.js");
  const { ViewerTimeZoneProvider } = await import("../components/viewer-time.tsx");
  const { TriggerEditor } = await import("../app/dashboard/[workspace]/flows/trigger-editor.tsx");
  const { parseFlow } = await import("@/lib/store");
  for (const zone of ["Asia/Tehran", "Asia/Calcutta", "UTC+10", ""]) {
    const flow = parseFlow("digest.md", `---\ntrigger: schedule\nschedule: "0 9 * * *"\n${zone ? `timezone: ${zone}\n` : ""}---\n`);
    const editor = createElement(TriggerEditor, {
      workspace: "desk", flow: flow.name, trigger: "schedule", schedule: flow.schedule, timezone: flow.timezone, startOpen: true,
    });
    const html = renderToStaticMarkup(createElement(AppRouterContext.Provider, {
      value: Object.create(null),
      children: createElement(ViewerTimeZoneProvider, { timezone: "Australia/Sydney", children: editor }),
    }));
    assert.equal(html.match(/<input[^>]*aria-label="Timezone"[^>]*value="([^"]*)"/)?.[1], zone || "Default (UTC)");
    const save = html.match(/<button([^>]*)>Save<\/button>/);
    assert.ok(save);
    assert.doesNotMatch(save[1], /\sdisabled(?:=|\s|$)/);
  }
});
