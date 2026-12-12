import assert from "node:assert/strict";
import { chromium } from "playwright";
import { unzipSync } from "fflate";
import { readFile } from "node:fs/promises";

const browser = await chromium.launch({ executablePath: process.env.CLINIC_CHROME, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", acceptDownloads: true });
  page.setDefaultTimeout(45_000);
  await page.goto(process.env.CLINIC_DEMO_URL ?? "http://127.0.0.1:3000", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Batch", exact: true }).click();
  await page.getByLabel("Choose files").setInputFiles(["samples/field-service-form.pdf", "samples/river-notes-01.jpg"]);
  await page.getByLabel("Batch task", { exact: true }).selectOption("Cover private details");
  await page.getByText("Review what to cover", { exact: true }).nth(1).waitFor();
  assert.equal(await page.locator(".batch-tally").innerText().then(text => text.startsWith("0 of 2 ready")), true);
  await page.getByRole("button", { name: "Review field-service-form.pdf", exact: true }).click();
  await page.getByRole("button", { name: "Select suggestions on this page" }).click();
  await page.getByLabel("Preview zoom").selectOption("1.5");
  const desk = page.locator(".redaction-desk");
  const raster = desk.locator("img");
  await page.getByRole("button", { name: "Draw a box" }).click();
  await page.getByRole("button", { name: "Cancel drawing" }).scrollIntoViewIfNeeded();
  await desk.locator(".preview-surface").evaluate(element => element.scrollTo(0, 0));
  const bounds = await raster.boundingBox();
  assert.ok(bounds);
  await page.mouse.move(bounds.x + bounds.width * .13, bounds.y + bounds.height * .12);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * .23, bounds.y + bounds.height * .16, { steps: 8 });
  await page.mouse.up();
  const box = desk.getByRole("button", { name: "Select Unconfirmed box" });
  await box.waitFor();
  const position = await box.evaluate(element => [parseFloat(element.style.left), parseFloat(element.style.top), parseFloat(element.style.width)]);
  assert.ok(position.every((coordinate, index) => Math.abs(coordinate - [13, 12, 10][index]) < 1), JSON.stringify(position));
  await page.getByRole("button", { name: "Add this box" }).click();
  await desk.getByRole("button", { name: "Delete drawn box" }).click();
  await page.getByLabel("Preview zoom").selectOption("1");
  await desk.screenshot({ path: "docs/screenshots/redaction-review.png", animations: "disabled" });
  await page.getByRole("button", { name: "Done reviewing" }).click();
  assert.equal(await page.getByRole("button", { name: "Run 1 file", exact: true }).isEnabled(), true);

  await page.getByRole("button", { name: "Review river-notes-01.jpg", exact: true }).click();
  assert.equal(await desk.locator(".region.selected").count(), 0);
  const selectSuggestions = desk.getByRole("button", { name: "Select suggestions on this page" });
  if (await selectSuggestions.isVisible()) await selectSuggestions.click();
  await desk.getByText("Enter a box by coordinates").click();
  for (const [field, value] of Object.entries({ left: "12", top: "12", width: "9", height: "5" })) {
    await desk.getByLabel(field + " %").fill(value);
  }
  await desk.getByRole("button", { name: "Preview box" }).click();
  await desk.getByRole("button", { name: "Add this box" }).click();
  await page.getByRole("button", { name: "Done reviewing" }).click();
  await page.getByRole("button", { name: "Review field-service-form.pdf", exact: true }).click();
  await desk.locator(".region.selected").nth(4).waitFor();
  assert.ok(await desk.locator(".region.selected").count() >= 5, "switching files preserves reviewed PDF selections");
  await page.getByRole("button", { name: "Done reviewing" }).click();
  await page.screenshot({ path: "docs/screenshots/batch-review.png", animations: "disabled" });
  await page.getByRole("button", { name: "Run 2 files", exact: true }).click();
  const downloadButton = page.getByRole("button", { name: "Download results and skipped-file report" });
  await downloadButton.waitFor({ timeout: 180_000 });
  const download = page.waitForEvent("download");
  await downloadButton.click();
  const artifact = await download;
  const path = await artifact.path();
  const zip = unzipSync(new Uint8Array(await readFile(path)));
  const summary = JSON.parse(Buffer.from(zip["failures.json"]).toString("utf8"));
  assert.equal(summary.failures.length, 0, JSON.stringify(summary));
  assert.equal(Object.keys(zip).filter(name => name.startsWith("results/")).length, 2);

  await page.getByRole("button", { name: "Sample files", exact: true }).click();
  await page.getByRole("button", { name: /Messy scan/ }).click();
  await page.getByText("workshop-scans.pdf", { exact: true }).first().waitFor();
  await page.getByRole("button", { name: "Batch", exact: true }).click();
  await page.getByLabel("Batch task", { exact: true }).selectOption("Review PDF pages");
  await page.getByRole("button", { name: "workshop-scans.pdf", exact: true }).click();
  await page.getByRole("button", { name: "Use suggested page fixes" }).click();
  await page.getByRole("button", { name: "Done reviewing" }).click();
  const runCleanup = page.getByRole("button", { name: "Run 1 file", exact: true });
  assert.equal(await runCleanup.isEnabled(), true);
  await runCleanup.click();
  await page.getByRole("button", { name: "View result" }).waitFor({ timeout: 180_000 });
  await page.getByText("Goal met", { exact: true }).waitFor();
  console.log("Verified per-file approvals, zoomed pointer placement, coordinate entry, ZIP download, and batch PDF review.");
} finally {
  await browser.close();
}
