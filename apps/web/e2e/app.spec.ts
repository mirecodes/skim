import { expect, test } from "@playwright/test";

const EXAMPLE = "2023-sun-learning-slip-detection";

test("gallery: filters, views, highlights, star", async ({ page }) => {
  await page.goto("#/");
  await expect(page.getByRole("heading", { name: "All papers" })).toBeVisible();
  await expect(page.locator(".bar span").first()).toHaveText("55 papers");
  await page.getByRole("button", { name: /^slip \d+$/ }).click();
  await expect(page.locator(".bar span").first()).toHaveText("7 papers");
  await page.getByRole("button", { name: /^slip \d+$/ }).click();
  await page.getByPlaceholder("Search title, author, summary").fill("locoformer");
  await expect(page.locator(".card")).toHaveCount(1);
  await page.getByPlaceholder("Search title, author, summary").fill("");
  await page.getByRole("button", { name: "By tag" }).click();
  await expect(page.locator(".day h2.tag").first()).toHaveText("failure-detection");
  await expect(page.getByRole("button", { name: /^Show \d+ more$/ }).first()).toBeVisible();
  await page.getByRole("button", { name: "By year" }).click();
  await page.getByRole("button", { name: "Highlights only" }).click();
  await expect(page.locator("main.skim .tl .p").first()).toBeHidden();
  await page.getByRole("button", { name: "Full summaries" }).click();

  const star = page.locator(".card .star").first();
  await star.click();
  await expect(star).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await expect(page.locator(".card .star").first()).toHaveAttribute("aria-pressed", "true");
  await page.locator(".card .star").first().click();
});

test("reader: chapters, equations, tables, keys, zoom", async ({ page }) => {
  await page.goto(`#/read/${EXAMPLE}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Learning Slip Detection/);
  await expect(page.locator(".chapter")).toHaveCount(5);
  await expect(page.locator(".katex").first()).toBeVisible();
  await expect(page.locator("table.results mark.m-result")).toHaveCount(1);
  await expect(page.locator(".up")).toHaveCount(1); // hero figure is linked, not repeated
  await page.keyboard.press("j");
  await page.waitForTimeout(800);
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(300);
  await page.keyboard.press("h");
  await expect(page.locator(".reader.skim")).toHaveCount(1);
  await page.keyboard.press("h");
  await page.locator("#hero .fig").click();
  await expect(page.locator(".zoom")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".zoom")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/#\/$/);
});

test("reader: Korean falls back to English and says so", async ({ page }) => {
  await page.goto(`#/read/${EXAMPLE}`);
  await page.getByRole("button", { name: "한국어" }).first().click();
  await expect(page.getByText("한국어 번역이 아직 없어 영어로 표시합니다.")).toBeVisible();
  await page.getByRole("button", { name: "EN" }).first().click();
});

test("manage: hide and delete can be undone", async ({ page }) => {
  page.on("dialog", (d) => d.dismiss()); // "move PDFs too?" -> no
  await page.goto("#/manage/papers");
  const row = page.locator("table.grid tbody tr").first();
  const title = (await row.locator("td a").textContent())!;
  await row.locator("input[type=checkbox]").check();
  await page.getByRole("button", { name: "Hide" }).click();
  await page.goto("#/manage/hidden");
  await expect(page.getByText(title)).toBeVisible();
  await page.getByRole("button", { name: "Restore" }).first().click();
  await expect(page.getByText("Nothing here.")).toBeVisible();

  await page.goto("#/manage/papers");
  await page.locator("table.grid tbody tr").first().locator("input[type=checkbox]").check();
  await page.getByRole("button", { name: "Delete" }).click();
  await page.goto("#/manage/trash");
  await expect(page.getByText(title)).toBeVisible();
  await page.getByRole("button", { name: "Restore" }).first().click();
  await page.goto("#/");
  await expect(page.locator(".bar span").first()).toHaveText("55 papers");
});

test("manage: tags can be renamed", async ({ page }) => {
  await page.goto("#/manage/tags");
  const input = page.locator(".tm input").filter({ hasText: "" }).nth(0);
  await input.fill("failure detection x");
  await input.blur();
  await page.goto("#/");
  await expect(page.getByRole("button", { name: /^failure-detection-x \d+$/ })).toBeVisible();
});
