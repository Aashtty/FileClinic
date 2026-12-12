import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";

const base = process.env.CLINIC_DEMO_URL ?? "http://localhost:3000";
const output = "docs/screenshots";
const frames = "docs/.capture";
await mkdir(output, { recursive: true });
await mkdir(frames, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CLINIC_CHROME || undefined,
  headless: true,
});
const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
const page = await desktop.newPage();
page.setDefaultTimeout(90_000);
const uncaught = [];
page.on("pageerror", error => uncaught.push(error.message));

async function screenshot(name, target = page) {
  await target.evaluate(() => document.fonts.ready.then(() => true));
  await target.screenshot({ path: join(output, name + ".png"), fullPage: true, animations: "disabled" });
}

async function frame(name) {
  await page.screenshot({ path: join(frames, name + ".png"), animations: "disabled" });
}

async function checkJob(outcome, captureProgress = false) {
  await page.getByRole("button", { name: "Prepare file" }).click();
  if (captureProgress) {
    await page.locator(".processing-steps li.running").first().waitFor({ timeout: 25_000 }).catch(() => {});
    if (await page.locator(".processing").isVisible()) {
      await page.locator(".processing").scrollIntoViewIfNeeded();
      await frame("progress");
    }
  }
  await page.getByRole("heading", { name: /Your file is ready|Check your result/ }).waitFor({ timeout: 300_000 });
  assert.equal(await page.locator(".goal-outcome").innerText(), outcome);
}
async function downloadReport(name) {
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "JSON", exact: true }).click();
  await (await download).saveAs(join("docs", name));
}

try {
  await page.goto(base, { waitUntil: "networkidle" });
  await screenshot("workspace");
  await frame("workspace");
  await page.getByLabel("Choose files").setInputFiles("samples/harbor-application-scan.pdf");
  await page.getByRole("heading", { name: "File health check" }).waitFor({ timeout: 300_000 });
  await page.getByText("This PDF has no text layer.", { exact: false }).scrollIntoViewIfNeeded();
  await frame("health");
  await page.getByLabel("Describe your goal").fill("Make this scanned form searchable and fit under 2 MB");
  await frame("goal");
  await page.getByRole("button", { name: "Suggest a plan" }).click();
  await page.getByRole("heading", { name: "Review your plan" }).scrollIntoViewIfNeeded();
  await screenshot("plan");
  await frame("plan");
  await checkJob("Goal met", true);
  await page.locator(".comparison").scrollIntoViewIfNeeded();
  await screenshot("result");
  await frame("result");
  await page.getByRole("button", { name: "Next page" }).click();
  await page.getByLabel("Search the output text").fill("Harbor");
  assert.ok(await page.getByText("Found “Harbor”", { exact: false }).isVisible());
  await frame("search");
  await downloadReport("sample-success.json");
  await page.getByRole("button", { name: "Sample files" }).click();
  await page.getByRole("button", { name: /Impossible size target/ }).click();
  await page.getByRole("button", { name: "Prepare file" }).waitFor({ timeout: 300_000 });
  await checkJob("Needs review");
  await screenshot("needs-review");
  await downloadReport("sample-needs-review.json");
  await page.getByText("Upload size limit", { exact: true }).scrollIntoViewIfNeeded();
  await frame("failure");

  await page.getByRole("button", { name: "Sample files" }).click();
  await page.getByRole("button", { name: /Photo for a web form/ }).click();
  const photoRun = page.getByRole("button", { name: "Resize image", exact: true });
  await photoRun.waitFor({ timeout: 300_000 });
  await page.getByLabel("Longest side").fill("640");
  await page.getByText("640 × 475 px").waitFor();
  await screenshot("photo-workflow");
  await photoRun.click();
  await page.getByRole("heading", { name: "Your file is ready" }).waitFor({ timeout: 300_000 });
  await page.getByRole("link", { name: "Download prepared file" }).waitFor();

  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
  mobile.on("pageerror", error => uncaught.push(error.message));
  await mobile.goto(base, { waitUntil: "networkidle" });
  assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "mobile has a horizontal overflow");
  assert.equal(await mobile.locator("html").getAttribute("data-theme"), "dark");
  await screenshot("mobile-dark", mobile);
  await mobile.getByRole("button", { name: "Switch to light theme" }).click();
  assert.equal(await mobile.locator("html").getAttribute("data-theme"), "light");
  await screenshot("mobile", mobile);
  await mobile.getByRole("button", { name: "Sample files" }).click();
  assert.ok(await mobile.getByRole("dialog").isVisible());
  await mobile.keyboard.press("Escape");
  assert.equal(await mobile.getByRole("dialog").count(), 0);
  assert.deepEqual(uncaught, []);
  console.log("Verified desktop OCR, photo resizing, failure handling, report downloads, mobile layout, theme and keyboard dismissal.");
} finally {
  await browser.close();
}
