import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { ClaudeCodeSetup, CreateKeyFooter, KeyManager } from "../app/dashboard/settings/keys.tsx";
import { BrandContext, LocaleContext } from "../i18n/locale-context";
import { registerPersian } from "../i18n/index";
import { CATALOG_FA } from "../messages/fa";
import TERMS_FA from "../messages/fa/terms.json" with { type: "json" };

test("a project with no published flows explains the disabled A2A key button in both languages", () => {
  const props = { disabled: true, busy: false, unpublishedProject: "smoke" };
  const en = renderToStaticMarkup(createElement(CreateKeyFooter, props));
  assert.match(en, /<button[^>]*disabled[^>]*aria-describedby="a2a-key-publish-help"/);
  assert.match(en, /This project has no flows published over A2A/);
  assert.match(en, /a2a: \{ publish: true \}/);
  assert.match(en, /foldrun a2a publish &lt;flow&gt; --to smoke/);
  registerPersian(CATALOG_FA, TERMS_FA);
  const fa = renderToStaticMarkup(createElement(LocaleContext.Provider, { value: "fa" },
    createElement(BrandContext.Provider, { value: "cloudagent" }, createElement(CreateKeyFooter, props))));
  assert.match(fa, /هیچ فلویی در این پروژه از طریق A2A منتشر نشده است/);
  assert.match(fa, /koder a2a publish &lt;flow&gt; --to smoke/);
  const ready = renderToStaticMarkup(createElement(CreateKeyFooter, { disabled: false, busy: false }));
  assert.doesNotMatch(ready, /disabled=""|a2a-key-publish-help/);
});

test("Claude Code setup describes platform access and shows the customer header only when needed", () => {
  registerPersian(CATALOG_FA, TERMS_FA);
  const render = (locale: "en" | "fa", requireCustomer: boolean) => renderToStaticMarkup(
    createElement(LocaleContext.Provider, { value: locale }, createElement(ClaudeCodeSetup, {
      url: "https://gateway.example.test", keyPrefix: "fr_api_xxxxx", requireCustomer,
    })),
  );
  for (const locale of ["en", "fa"] as const) {
    const access = locale === "en" ? /platform access according to its role and project scope/ : /بر اساس نقش و محدودهٔ پروژه‌هایش/;
    const customer = locale === "en" ? /requires an end customer on every call/ : /در هر درخواست به شناسهٔ مشتری نهایی نیاز دارد/;
    const required = render(locale, true);
    assert.match(required, /ANTHROPIC_CUSTOM_HEADERS=.*x-foldrun-customer: &lt;id&gt;/);
    assert.match(required, access);
    assert.match(required, customer);
    const optional = render(locale, false);
    assert.match(optional, access);
    assert.doesNotMatch(optional, /ANTHROPIC_CUSTOM_HEADERS/);
    assert.doesNotMatch(optional, customer);
  }
});

test("only an admin of every project sees the Models button for a scoped model-enabled key", () => {
  const router = { back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, prefetch() {}, bfcacheId: "/" };
  const keys = [{
    id: "key", label: "Desk key", prefix: "fr_api_xxxxx", createdAt: "2026-12-18", revokedAt: null,
    role: "viewer" as const, workspaces: ["desk"], gateway: { capUsd: null, dailyUsd: null, credential: "account" as const },
  }];
  const render = (scoped: boolean) => renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router },
    createElement(KeyManager, { tenant: "acme", keys, workspaces: ["desk"], scoped, now: Date.parse("2026-12-18") })));
  assert.match(render(false), />Models<\/button>/);
  assert.doesNotMatch(render(true), />Models<\/button>/);
  assert.match(render(true), /Desk key/);
});
