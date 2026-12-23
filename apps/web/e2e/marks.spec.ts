/** Star and read marks on the published site, against a stand-in for the GitHub API. */
import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SITE = "http://127.0.0.1:4393/";
type Marks = Record<string, { star?: boolean; read?: boolean }>;

// The real library, only read here, so these tests can run beside app.spec.ts, which changes its own copy.
const DATA = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../data");
const json = (f: string) => JSON.parse(fs.readFileSync(path.join(DATA, f), "utf8"));
const INDEX = {
  mode: "public",
  library: json("library.json"),
  papers: fs.readdirSync(path.join(DATA, "papers")).filter((id) => fs.existsSync(path.join(DATA, "papers", id, "paper.json"))).map((id) => {
    const { local, visibility, trashedAt, ...p } = json(`papers/${id}/paper.json`);
    return { ...p, starred: false, figures: true, digests: { en: fs.existsSync(path.join(DATA, "papers", id, "digest.en.json")), ko: false, koStale: false } };
  }),
};

/** marks.json as GitHub would keep it. `conflicts`: that many saves fail because another device saved first. */
async function github(page: Page, o: { marks?: Marks; conflicts?: number } = {}) {
  const hub = { marks: o.marks ?? {}, rev: 1, saves: 0, calls: 0, offline: false, valid: "github_pat_good", conflicts: o.conflicts ?? 0 };
  await page.route("https://api.github.com/**", async (route) => {
    const req = route.request();
    const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    hub.calls++;
    if (hub.offline) return route.abort();
    if (req.headers().authorization !== `Bearer ${hub.valid}`) return route.fulfill({ status: 401, headers: cors, json: {} });
    if (req.method() === "PUT") {
      const b = req.postDataJSON() as { content: string; sha: string };
      if (hub.conflicts-- > 0) { hub.marks = { ...hub.marks, "from-another-device": { read: true } }; hub.rev++; }
      if (b.sha !== String(hub.rev)) return route.fulfill({ status: 409, headers: cors, json: {} });
      hub.marks = JSON.parse(Buffer.from(b.content, "base64").toString()) as Marks;
      hub.rev++;
      hub.saves++;
    }
    await route.fulfill({ headers: cors, json: { content: Buffer.from(JSON.stringify(hub.marks)).toString("base64"), sha: String(hub.rev) } });
  });
  await page.route(`${SITE}data/**`, (route) => {
    const rel = decodeURIComponent(new URL(route.request().url()).pathname);
    return rel === "/data/index.json" ? route.fulfill({ json: INDEX }) : route.fulfill({ path: path.join(DATA, rel.slice("/data/".length)) });
  });
  return hub;
}
async function signIn(page: Page, token: string) {
  await page.goto(`${SITE}#/`);
  await page.getByText("Settings").click();
  await page.getByRole("link", { name: "Sign in" }).click();
  await page.getByLabel("Token").fill(token);
  await page.getByRole("button", { name: "Sign in" }).click();
}

test("visitors see no buttons, and nothing asks GitHub", async ({ page }) => {
  const hub = await github(page);
  await page.goto(`${SITE}#/`);
  await expect(page.locator(".card").first()).toBeVisible();
  await expect(page.locator("button.star, .badge")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^(Select|Show all|Unread)$/ })).toHaveCount(0);
  expect(hub.calls).toBe(0);
});

test("the owner signs in once, and marks reach GitHub", async ({ page }) => {
  const hub = await github(page, { marks: { "2023-sun-learning-slip-detection": { star: true, read: true } }, conflicts: 1 });
  await signIn(page, "github_pat_wrong");
  await expect(page.getByRole("alert")).toContainText("does not accept this token");
  await page.getByLabel("Token").fill("github_pat_good");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();

  await page.getByRole("link", { name: /All papers/ }).click();
  const sun = page.locator(".card", { hasText: "Learning Slip Detection for Agile Locomotion" });
  await expect(sun).toHaveClass(/starred read/); // marked on another device
  await expect(page.getByRole("button", { name: /^(Hide|Delete|Analyze|Show all)$/ })).toHaveCount(0);

  // The first save meets one from another device; both are kept.
  await sun.locator(".star").click();
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await sun.locator(".fig").click();
  await expect(page.locator(".pickbar .act")).toHaveCount(2); // Unread and Cancel
  await page.locator(".pickbar").getByRole("button", { name: "Unread" }).click();
  await expect.poll(() => hub.marks).toEqual({ "2023-sun-learning-slip-detection": { star: false, read: false }, "from-another-device": { read: true } });
  expect(hub.saves).toBeLessThanOrEqual(2); // no more than one per tap

  await page.reload(); // still signed in
  await expect(sun.locator("button.star")).toHaveAttribute("aria-pressed", "false");

  // Offline: the mark stays on screen and is sent at the next visit.
  hub.offline = true;
  await page.goto(`${SITE}#/read/2023-sun-learning-slip-detection`);
  const read = page.locator(".toolbar").getByRole("button", { name: "Read", exact: true });
  await read.click();
  await expect(read).toHaveAttribute("aria-pressed", "true");
  await page.waitForTimeout(1500);
  hub.offline = false;
  await page.reload();
  await expect.poll(() => hub.marks["2023-sun-learning-slip-detection"].read).toBe(true);
  await expect(read).toHaveAttribute("aria-pressed", "true");

  // An expired token signs this browser out and says so.
  hub.valid = "github_pat_new";
  await page.reload();
  await expect(page.getByText(/may have expired/)).toBeVisible();
  await expect(read).toHaveCount(0);
});
