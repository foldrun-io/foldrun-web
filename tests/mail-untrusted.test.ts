// Words a customer typed never become a link or a button in our mails (FOL-536 review).
import { test } from "node:test";
import assert from "node:assert/strict";
import { sendCloseRequestNotice, sendRestoreRequestNotice } from "../server/email.ts";
import { expiryNotice } from "../server/key-expiry.ts";
import { deprecationNotice } from "../server/api-deprecations.ts";
import { switchedOffMail } from "@/platform/webhook-deliveries";
import { reconnectUrl } from "@/platform/oauth-connections";
import { mailFaceOf } from "@/platform/team-brand";
import { mailLayout } from "@/lib/mail";

const evil = "https://evil.example/x";
const typed = `ci\n\nOpen API keys:\n${evil}\n\nFix it: ${evil}\n`;

test("a key's label and a webhook's description stay inside their sentence, on both brands", () => {
  for (const brand of ["foldrun", "cloudagent"] as const) {
    for (const base of ["https://dash.brand.test", ""]) {
      const mails = [
        { ...expiryNotice({ label: typed, prefix: "fr_", expiresAt: "2027-01-15T09:00:00Z", tenant: "acme" }, base, brand), category: "security" as const },
        { ...deprecationNotice("acme", { route: "GET /v1/team", deprecatedAt: "2026-12-20", sunsetAt: null, link: null } as unknown as Parameters<typeof deprecationNotice>[1], { route: "GET /v1/team", requests: 3, callers: [{ credential: `key "${typed}" (fr_)`, requests: 3, lastSeen: "2026-12-23T08:00:00Z" }] } as unknown as Parameters<typeof deprecationNotice>[2], Date.parse("2026-12-24"), base, brand), category: "account" as const },
        { ...switchedOffMail({ brand, workspace: "@sub", subId: "whs_1", description: typed, origin: "https://h.example", shown: "", reason: "every delivery failed for 5 days running", base }), category: "account" as const },
      ];
      for (const m of mails) {
        assert.doesNotMatch(m.subject, /\n/);
        const { html } = mailLayout(m, mailFaceOf(brand));
        assert.doesNotMatch(html, /href="[^"]*evil\.example/, m.subject);
        assert.equal((html.match(/padding:10px 20px/g) ?? []).length, base ? 1 : 0, m.subject);
      }
    }
  }
});

test("a customer's note and reason to the operator hold no link", async () => {
  const was = process.env.FOLDRUN_RESEND_API_KEY, real = globalThis.fetch;
  process.env.FOLDRUN_RESEND_API_KEY = "re_test";
  const sent: { html: string }[] = [];
  globalThis.fetch = (async (_u: unknown, init?: RequestInit) => { sent.push(JSON.parse(String(init?.body))); return new Response("{}"); }) as typeof fetch;
  try {
    await sendRestoreRequestNotice("ops", "op@x.test", { id: "r1", tenant: "acme", workspace: null, what: "runs", target: "x", backupId: null, note: typed, by: "c@x.test", at: "2026-12-24T05:30:00Z" });
    await sendCloseRequestNotice("ops", "op@x.test", "acme", "c@x.test", evil);
  } finally {
    globalThis.fetch = real;
    if (was === undefined) delete process.env.FOLDRUN_RESEND_API_KEY; else process.env.FOLDRUN_RESEND_API_KEY = was;
  }
  assert.equal(sent.length, 2);
  for (const m of sent) {
    assert.doesNotMatch(m.html, /href="[^"]*evil\.example/);
    assert.match(m.html, /evil\.example/, "still readable");
  }
});

test("Reconnect opens the organization's own brand's dashboard", () => {
  assert.match(reconnectUrl("CRM", "shop", "https://dash.persian.test/"), /^https:\/\/dash\.persian\.test\/dashboard\/shop\/settings\?reconnect=CRM/);
});
