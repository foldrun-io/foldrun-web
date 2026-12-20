// Key dashboard pages, light and dark, against committed baselines
// (FOL-196). Runs first on a fresh quality stack (quality/run.sh), so the
// data is always the same: one account, the `hello` fixture workspace, no
// runs. What differs between two runs by nature — the version, times, ids —
// is masked; everything else is compared.
import { test, expect } from "@playwright/test";

const base = process.env.QUALITY_URL;
const ws = process.env.QUALITY_WS || "quality-load";
const email = process.env.QUALITY_EMAIL;
const password = process.env.QUALITY_PASSWORD;

// Never the same twice: masked as boxes, compared as boxes.
const VOLATILE = [
  "time",
  "[data-volatile]",
  "[data-version]",
  "[data-testid='version']",
];

const settle = async (page) => {
  await page.waitForLoadState("networkidle");
  // Web fonts and images done before the shot.
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
};

const shoot = async (page, name, extra = []) => {
  await settle(page);
  const mask = [...VOLATILE, ...extra].map((s) => page.locator(s));
  await expect(page).toHaveScreenshot(`${name}.png`, { fullPage: false, mask });
};

test.beforeEach(async ({ page }) => {
  // Every clock the page reads is the same day: relative times read alike.
  await page.clock.install({ time: new Date("2026-11-16T09:00:00Z") });
});

test("sign-in page", async ({ page }) => {
  await page.goto(`${base}/login`);
  await page.getByLabel(/email/i).waitFor();
  await shoot(page, "login");
});

test.describe("signed in", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(`${base}/login`);
    await page.getByLabel(/email/i).fill(email);
    await page.getByLabel(/password/i).fill(password);
    await page.getByRole("button", { name: /sign in|log in|continue/i }).first().click();
    await page.waitForURL(/\/dashboard/);
  });

  const pages = [
    ["workspaces", "/dashboard"],
    ["workspace", `/dashboard/${ws}`],
    ["flows", `/dashboard/${ws}/flows`],
    ["agents", `/dashboard/${ws}/agents`],
    ["runs", "/dashboard/runs"],
    ["settings", "/dashboard/settings"],
    ["docs", "/dashboard/docs"],
  ];
  for (const [name, path] of pages) {
    test(name, async ({ page }) => {
      await page.goto(`${base}${path}`);
      await shoot(page, name);
    });
  }
});

test.describe("dashboard search", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(`${base}/login`);
    await page.getByLabel(/email/i).fill(email);
    await page.getByLabel(/password/i).fill(password);
    await page.getByRole("button", { name: /sign in|log in|continue/i }).first().click();
    await page.waitForURL(/\/dashboard/);
    // The trigger works once React has hydrated; a key pressed before that is lost.
    await page.waitForLoadState("networkidle");
  });

  test("opens from the top bar and supports keyboard navigation", async ({ page }) => {
    // The wide trigger's name is its visible text (WCAG 2.5.3, label in name).
    const trigger = page.getByRole("button", { name: "Find…", exact: true });
    await expect(trigger).toHaveCount(1);
    await expect(trigger).toContainText("Find");
    await trigger.focus();
    await page.keyboard.press("Enter");

    const dialog = page.getByRole("dialog", { name: "Find" });
    const input = dialog.getByRole("combobox");
    await expect(input).toBeFocused();
    await page.keyboard.insertText("Members");
    await expect(dialog.getByRole("group", { name: /organization settings/i }).getByRole("option", { name: /members/i })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();

    await page.keyboard.press("f");
    await expect(input).toBeFocused();
    await page.keyboard.insertText("getting started");
    await expect(dialog.getByRole("group", { name: "Docs" }).getByRole("option", { name: /getting started/i })).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/dashboard\/docs\/getting-started/);
  });

  test("keeps one icon launcher on a phone", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const trigger = page.getByRole("button", { name: "Find", exact: true });
    await expect(trigger).toHaveCount(1);
    await expect(trigger).toHaveText("");
    await trigger.click();
    await expect(page.getByRole("combobox", { name: "Find" })).toBeFocused();
    await page.keyboard.press("Control+k");
    await expect(page.getByRole("dialog", { name: "Find" })).toBeHidden();
  });
});

test("organization settings changes the URL and unmounts the previous section", async ({ page }) => {
  await page.goto(`${base}/login`);
  await page.getByLabel(/email/i).fill(email);
  await page.getByLabel(/password/i).fill(password);
  await page.getByRole("button", { name: /sign in|log in|continue/i }).first().click();
  await page.waitForURL(/\/dashboard/);

  await page.goto(`${base}/dashboard/settings?tab=general`);
  await expect(page.locator("#timezone")).toBeVisible();
  await expect(page.locator("#provider")).toHaveCount(0);
  await page.getByRole("link", { name: "Models", exact: true }).click();
  await expect(page).toHaveURL(/\btab=models\b/);
  await expect(page.locator("#model-key")).toBeVisible();
  await expect(page.locator("#timezone")).toHaveCount(0);
  await expect(page.locator("#provider-check")).toHaveCount(0);

  await page.goto(`${base}/dashboard/settings#part-models`);
  await expect(page).toHaveURL(/\btab=models#models$/);
  await expect(page.locator("#model-key")).toBeVisible();

  await page.goto(`${base}/dashboard/settings#part-policies`);
  await expect(page).toHaveURL(/\btab=policies#policies$/);
  await expect(page.locator("#governance")).toBeVisible();

  await page.goto(`${base}/dashboard/settings?tab=git`);
  await expect(page).toHaveURL(/\btab=advanced#git$/);
  await expect(page.locator("#git")).toBeVisible();

  await page.goto(`${base}/dashboard/settings?tab=advanced#flags`);
  await expect(page.locator("#flags")).toBeVisible();
  await expect(page).toHaveURL(/#flags$/);
  const preview = page.getByRole("link", { name: "Show every schedule and when it next fires" });
  await expect(preview).toBeVisible();
  await expect(page.locator('#schedules a[href$="scheduling#schedules"]')).toHaveCount(0);
  await preview.click();
  await expect(page).toHaveURL(/[?&]schedules=1(&[^#]*)?#schedules$/);
  await expect(page.locator('#schedules a[href$="scheduling#schedules"]')).toBeVisible();

  await page.goto(`${base}/dashboard/settings#provider-check`);
  await expect(page).toHaveURL(/\btab=secrets#provider-check$/);
  await expect(page.locator("#provider-check")).toBeVisible();
  await expect(page.locator("#model-key")).toHaveCount(0);
});
