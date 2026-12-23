import { expect, test } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makePdf } from "../../server/test/make-pdf";

const EXAMPLE = "2023-sun-learning-slip-detection";

test("gallery: filters, grouping, settings menu, star", async ({ page }) => {
  await page.goto("#/");
  await expect(page.getByRole("heading", { name: "Reference Papers" })).toBeVisible();
  // The test runs on a copy of data/, so counts follow the real library.
  await expect(page.locator(".card").first()).toBeVisible();
  await expect(page.locator(".bar span").first()).toHaveText(`${await page.locator(".card").count()} papers`);
  const slip = page.getByRole("button", { name: /^slip \d+$/ });
  const n = (await slip.textContent())!.match(/\d+/)![0];
  await slip.click();
  await expect(page.locator(".bar span").first()).toHaveText(`${n} papers`);
  // One tag at a time: another tag replaces it, and clicking the selected one clears it.
  const fall = page.getByRole("button", { name: /^fall-recovery \d+$/ });
  const m = (await fall.textContent())!.match(/\d+/)![0];
  await fall.click();
  await expect(page.locator(".tg[aria-pressed=true]")).toHaveCount(1);
  await expect(page.locator(".bar span").first()).toHaveText(`${m} papers`);
  await page.getByRole("button", { name: /^fall-recovery \d+$/ }).click();
  await expect(page.locator(".tg[aria-pressed=true]")).toHaveCount(0);
  await page.getByPlaceholder("Search title, author, summary").fill("locoformer");
  await expect(page.locator(".card")).toHaveCount(1);
  await page.getByPlaceholder("Search title, author, summary").fill("");
  await page.getByRole("button", { name: "Tag", exact: true }).click();
  await expect(page.locator(".day h2.tag").first()).toHaveText("failure-detection");
  await expect(page.getByRole("button", { name: /^Show \d+ more$/ }).first()).toBeVisible();
  await page.getByRole("button", { name: "Year", exact: true }).click();
  // Inside a year: starred first, then A-Z. The test library is a copy of the real one, so it may have stars.
  const cards = await page.locator(".day").first().locator(".card").evaluateAll((els) => els.map((e) => [e.querySelector(".star")?.getAttribute("aria-pressed") === "true" ? 0 : 1, e.querySelector("h3")!.textContent!] as const));
  expect(cards).toEqual([...cards].sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1])));
  await expect(page.locator(".card .tl mark.m-caveat")).toHaveCount(0); // cards show two highlight colors only
  await page.getByPlaceholder("Search title, author, summary").fill("Learning Slip Detection for Agile");
  await expect(page.locator(".card")).not.toHaveClass(/raw/); // analysed: full colour
  await page.getByPlaceholder("Search title, author, summary").fill("SlipSense");
  await expect(page.locator(".card")).toHaveClass(/raw/); // not analysed: dimmed
  await page.getByPlaceholder("Search title, author, summary").fill("");

  await page.getByText("Settings").click();
  await page.getByRole("button", { name: "Dark", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByRole("button", { name: "Auto", exact: true }).click();
  await expect(page.locator("html")).not.toHaveAttribute("data-theme", /./);
  await page.keyboard.press("Escape");
  await expect(page.locator(".menu .panel")).toBeHidden();

  // Starring the last paper of the first year moves it to the front of that year, and it stays starred after a reload.
  const year = page.locator(".day").first();
  const last = (await year.locator(".card h3").last().textContent())!;
  await year.locator(".card .star").last().click();
  await expect(year.locator(".card h3").first()).toHaveText(last);
  await page.reload();
  await expect(page.locator(".day").first().locator(".card .star").first()).toHaveAttribute("aria-pressed", "true");
  await page.locator(".day").first().locator(".card .star").first().click();
});

test("gallery: recently added, grouped by week", async ({ page }) => {
  // Four papers with known dates; the clock is fixed on Wednesday 2026-12-23.
  await page.clock.setFixedTime(new Date(2026, 11, 23, 12));
  const added = [new Date(2026, 11, 21, 0, 5), new Date(2026, 11, 23, 9), new Date(2026, 11, 20, 23, 55), new Date(2026, 10, 30, 12)]; // Mon, Wed, last Sunday, an older Monday
  await page.route("**/data/index.json", async (route) => {
    const res = await route.fetch();
    const ix = await res.json();
    ix.papers = ix.papers.filter((p: { visibility: string }) => p.visibility === "active").slice(0, 4).map((p: object, i: number) => ({ ...p, title: `P${i}`, starred: false, addedAt: added[i].toISOString() }));
    await route.fulfill({ response: res, json: ix });
  });
  await page.goto("#/");
  await page.getByRole("button", { name: "Added", exact: true }).click();
  await expect(page.locator(".day h2")).toHaveText(["This week", "Last week", /^Nov 30\s–\sDec 6$/]);
  await expect(page.locator(".card h3")).toHaveText(["P1", "P0", "P2", "P3"]);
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

test("reader: the text column grows with the window, up to a limit", async ({ page }) => {
  await page.goto(`#/read/${EXAMPLE}`);
  for (const [width, column] of [[1280, 760], [1800, 900], [2560, 1000]]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(async () => Math.round((await page.locator(".paper").boundingBox())!.width)).toBe(column);
  }
});

test("reader: the toolbar shows the text size and stars, marks, hides and deletes the paper", async ({ page }) => {
  await page.goto(`#/read/${EXAMPLE}`);
  const bar = page.locator(".toolbar");
  await expect(bar.locator(".fsz")).toHaveText("17");
  await bar.getByRole("button", { name: "Text size +" }).click();
  await expect(bar.locator(".fsz")).toHaveText("18");
  for (const name of ["Star", "Read"]) {
    const b = bar.getByRole("button", { name, exact: true });
    const was = await b.getAttribute("aria-pressed");
    await b.click();
    await expect(b).toHaveAttribute("aria-pressed", was === "true" ? "false" : "true");
    await b.click();
    await expect(b).toHaveAttribute("aria-pressed", was!);
  }
  const card = page.locator(".card", { hasText: "Learning Slip Detection for Agile Locomotion" });
  await bar.getByRole("button", { name: "Hide" }).click();
  await expect(page).toHaveURL(/#\/$/);
  await expect(card).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(card).toHaveCount(1);

  await page.goto(`#/read/${EXAMPLE}`);
  page.once("dialog", (d) => d.dismiss());
  await bar.getByRole("button", { name: "Delete" }).click();
  await expect(page).toHaveURL(/#\/read\//); // cancelled: still here
  page.once("dialog", (d) => d.accept());
  await bar.getByRole("button", { name: "Delete" }).click();
  await expect(page).toHaveURL(/#\/$/);
  await expect(card).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(card).toHaveCount(1);
});

test("reader: Korean falls back to English and says so", async ({ page }) => {
  await page.goto(`#/read/${EXAMPLE}`);
  await page.getByRole("button", { name: "한국어" }).first().click();
  await expect(page.getByText("There is no Korean translation yet, so this is shown in English.")).toBeVisible();
  await expect(page.getByRole("link", { name: /All papers/ })).toBeVisible(); // the interface stays English
  await page.goto("#/read/2026-shete-hierarchical-tip-over-prediction"); // translated
  await expect(page.locator(".chapter .prose").first()).toContainText(/[가-힣]/);
  await expect(page.getByText("There is no Korean translation yet")).toHaveCount(0);
  await page.getByRole("button", { name: "EN" }).first().click();
});

test("manage: hide and delete can be undone", async ({ page }) => {
  page.on("dialog", (d) => d.dismiss()); // "move PDFs too?" -> no
  await page.goto("#/");
  await expect(page.locator(".card").first()).toBeVisible();
  const total = (await page.locator(".bar span").first().textContent())!;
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
  await expect(page.locator(".bar span").first()).toHaveText(total);
});

test("gallery: picked papers can be hidden, and that can be undone", async ({ page }) => {
  await page.goto("#/");
  const cards = page.locator(".card");
  await expect(cards.first()).toBeVisible();
  const total = await cards.count();
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.locator(".card .fig").nth(0).click();
  await page.locator(".card .fig").nth(1).click();
  await page.locator(".pickbar").getByRole("button", { name: "Hide" }).click();
  await expect(page.getByText("2 papers hidden")).toBeVisible();
  await expect(cards).toHaveCount(total - 2);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(cards).toHaveCount(total);
});

test("gallery: Show all lists hidden papers too, and they can be unhidden there", async ({ page }) => {
  await page.goto("#/");
  const cards = page.locator(".card"), hidden = page.locator(".card", { has: page.locator(".hid") });
  await expect(cards.first()).toBeVisible();
  const active = await cards.count();
  const showAll = page.getByRole("button", { name: "Show all", exact: true });
  await showAll.click();
  const already = await hidden.count(); // the copied library may have hidden papers of its own
  await expect(cards).toHaveCount(active + already);
  const pick = async (title: string, action: string) => {
    await page.getByRole("button", { name: "Select", exact: true }).click();
    await page.locator(".card", { has: page.getByRole("heading", { name: title }) }).locator(".fig").click();
    await page.locator(".pickbar").getByRole("button", { name: action, exact: true }).click();
  };
  const title = (await page.locator(".card:not(:has(.hid)) h3").first().textContent())!;
  await pick(title, "Hide");
  await expect(hidden).toHaveCount(already + 1); // marked, still listed
  await expect(cards).toHaveCount(active + already);
  await showAll.click();
  await expect(cards).toHaveCount(active - 1);
  await showAll.click();
  // Deleting a hidden paper and undoing it leaves it hidden.
  page.once("dialog", (d) => d.accept());
  await pick(title, "Delete");
  await expect(cards).toHaveCount(active + already - 1);
  await expect(page.getByText("1 paper moved to Trash")).toBeVisible(); // not the earlier message, which has an Undo too
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(hidden).toHaveCount(already + 1);
  await pick(title, "Unhide");
  await expect(hidden).toHaveCount(already);
  await showAll.click();
  await expect(cards).toHaveCount(active);
});

test("gallery: picked papers can be marked read and unread, and undone", async ({ page }) => {
  await page.goto("#/");
  await expect(page.locator(".card").first()).toBeVisible();
  const read = page.locator(".card.read");
  const before = await read.count();
  const ids = await page.locator(".card:not(.read) h3").evaluateAll((els) => els.slice(0, 2).map((e) => e.textContent!));
  const pick = async (action: string) => {
    await page.getByRole("button", { name: "Select", exact: true }).click();
    for (const title of ids) await page.locator(".card", { has: page.getByRole("heading", { name: title }) }).locator(".fig").click();
    await page.locator(".pickbar").getByRole("button", { name: action, exact: true }).click();
  };
  await pick("Read");
  await expect(page.getByText("2 papers marked as read")).toBeVisible();
  await expect(read).toHaveCount(before + 2);
  await expect(read.first().getByRole("img", { name: "Read" })).toBeVisible();
  await pick("Unread"); // all of them are read already
  await expect(read).toHaveCount(before);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(read).toHaveCount(before + 2);
  await pick("Unread");
  await expect(read).toHaveCount(before);
});

test("gallery: deleting picked papers asks first, and can be undone", async ({ page }) => {
  await page.goto("#/");
  const cards = page.locator(".card");
  await expect(cards.first()).toBeVisible();
  const total = await cards.count();
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.locator(".card .fig").first().click();
  const del = page.locator(".pickbar").getByRole("button", { name: "Delete" });
  let asked = "";
  page.once("dialog", (d) => { asked = d.message(); void d.dismiss(); });
  await del.click();
  expect(asked).toMatch(/^Delete 1 paper\?/);
  await expect(page.locator(".pickbar")).toContainText("1 selected"); // cancelled: nothing changed
  await expect(cards).toHaveCount(total);
  page.once("dialog", (d) => void d.accept());
  await del.click();
  await expect(page.getByText("1 paper moved to Trash")).toBeVisible();
  await expect(cards).toHaveCount(total - 1);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(cards).toHaveCount(total);
});

test("manage: tabs keep one width, and a queue status explains itself on hover", async ({ page }) => {
  const boxes = new Set<string>();
  for (const tab of ["papers", "queue", "tags", "projects", "publish", "hidden", "trash", "settings"]) {
    await page.goto(`#/manage/${tab}`);
    await expect(page.locator(".mtabs a[aria-current=page]")).toHaveText(tab, { ignoreCase: true });
    const b = (await page.locator(".mgr > section, .mgr > form").first().boundingBox())!;
    boxes.add(`${b.x} ${b.width}`);
  }
  expect([...boxes]).toHaveLength(1);
  await page.goto("#/manage/queue");
  const tip = page.getByText("Stopped with an error. Retry when ready.");
  await expect(tip).toBeHidden();
  await page.locator(".tips").getByText("Failed", { exact: true }).hover();
  await expect(tip).toBeVisible();
});

test("manage: the header and title sit where the gallery has them", async ({ page }) => {
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 900 });
    const boxes = async () => Promise.all(["header.nav", ".hero h1", ".menu"].map(async (q) => { const b = (await page.locator(q).boundingBox())!; return [b.x, b.y]; }));
    await page.goto("#/");
    await expect(page.locator(".card").first()).toBeVisible();
    const gallery = await boxes();
    await page.goto("#/manage");
    await expect(page.getByRole("heading", { name: "Management", level: 1 })).toBeVisible();
    await expect(page.locator(".mtabs a[aria-current=page]")).toHaveText("Papers"); // no tab in the address: Papers
    expect(await boxes()).toEqual(gallery);
  }
});

test("manage: Add papers takes several files", async ({ page }) => {
  let body = "";
  await page.route("**/api/upload", async (route) => { // answered here, so nothing is analysed
    body = route.request().postDataBuffer()!.toString("latin1");
    await route.fulfill({ json: { results: ["a.pdf", "b.pdf"].map((name) => ({ name, status: "added" })) } });
  });
  await page.goto("#/manage");
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Add papers" }).click();
  await (await chooser).setFiles(["a.pdf", "b.pdf"].map((name) => ({ name, mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") })));
  await expect(page.getByText("2 PDFs added. Analysis starts automatically.")).toBeVisible();
  expect(body.match(/filename="[ab]\.pdf"/g)).toHaveLength(2);
});

test("manage: tags can be renamed", async({ page }) => {
  await page.goto("#/manage/tags");
  const input = page.locator(".tm input").filter({ hasText: "" }).nth(0);
  await input.fill("failure detection x");
  await input.blur();
  await page.goto("#/");
  await expect(page.getByRole("button", { name: /^failure-detection-x \d+$/ })).toBeVisible();
});

// Last: the dropped PDFs get analysed (by the fake claude) and change the library.
test("drop: several PDFs at once are all added", async ({ page }) => {
  await page.goto("#/");
  const queue = (what: string) => page.evaluate((w) => fetch(`api/queue/${w}`, { method: "POST", headers: { "X-Skim": "1" } }).then((r) => r.status), what);
  expect(await queue("pause")).toBe(200); // the fake claude is fast; paused, the new PDFs stay "In progress" long enough to see
  const files = ["drop-a", "drop-b", "drop-c"].map((n, i) => {
    const f = path.join(os.tmpdir(), `${n}.pdf`);
    makePdf(f, `drop${i}`);
    return { name: `${n}.pdf`, b64: fs.readFileSync(f).toString("base64") };
  });
  const dt = await page.evaluateHandle((fs) => {
    const dt = new DataTransfer();
    for (const f of fs) dt.items.add(new File([Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))], f.name, { type: "application/pdf" }));
    return dt;
  }, files);
  await page.dispatchEvent("body", "dragenter", { dataTransfer: dt });
  await expect(page.getByText("Drop PDFs to add them")).toBeVisible();
  await page.dispatchEvent("body", "drop", { dataTransfer: dt });
  await expect(page.getByText("3 PDFs added. Analysis starts automatically.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "In progress" })).toBeVisible(); // shown before their analysis ends
  await expect(page.locator(".day").first().locator(".card")).toHaveCount(3);
  expect(await queue("resume")).toBe(200);
  await expect(page.getByRole("heading", { name: "In progress" })).toHaveCount(0, { timeout: 20_000 }); // analysed: now ordinary cards
});

test("gallery: pick papers and send them to the analysis queue", async ({ page }) => {
  await page.goto("#/");
  await page.getByPlaceholder("Search title, author, summary").fill("SlipSense");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.locator(".card .fig").first().click(); // in select mode a click picks instead of opening
  await expect(page).toHaveURL(/#\/$/);
  await expect(page.locator(".pickbar")).toContainText("1 selected");
  await page.locator(".pickbar").getByRole("button", { name: "Analyze" }).click();
  await expect(page.getByText("1 paper added to the analysis queue")).toBeVisible();
  await expect(page.locator(".pickbar")).toHaveCount(0);
});
