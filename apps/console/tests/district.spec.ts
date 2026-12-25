import { test, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import type { District } from "../src/district";

const district: District = JSON.parse(
  execFileSync(
    "python",
    [
      "-c",
      "import json; from data.district import district; print(json.dumps(dict(district(), version=1)))",
    ],
    { cwd: "../..", encoding: "utf8" },
  ),
);

async function open(page: Page) {
  await page.goto("/");
  await page.getByLabel("Access token").fill("local-fixture");
  await page.getByRole("button", { name: "Open console" }).click();
}

test("offline map and keyboard directory share every drill location", async ({
  page,
}) => {
  const external: string[] = [];
  page.on("request", (req) => {
    if (
      /^https?:/.test(req.url()) &&
      new URL(req.url()).hostname !== "127.0.0.1"
    )
      external.push(req.url());
  });
  await page.route("**/v1/district", async (route) => {
    expect(route.request().headers().authorization).toBe(
      "Bearer local-fixture",
    );
    await route.fulfill({ json: district });
  });
  await open(page);
  await expect(page.getByText(/Simulated data/)).toBeVisible();
  const table = page.getByRole("table");
  const map = page.getByRole("region", { name: "Study map" });
  await expect(map).toHaveAttribute("data-ready", "true", { timeout: 15000 });
  await expect(map.locator(".pin")).toHaveCount(district.locations.length);
  await expect(table.locator("tbody tr")).toHaveCount(
    district.locations.length,
  );
  for (const place of district.locations) {
    const row = table.getByRole("button", { name: new RegExp(place.name) });
    const pin = map.getByRole("button", { name: "Locate " + place.name });
    await expect(pin).toBeVisible();
    await row.press("Enter");
    await expect(pin).toHaveAttribute("aria-pressed", "true");
  }
  await map.getByRole("button", { name: "Locate West store" }).click();
  await expect(
    table.getByRole("button", { name: /West store/ }),
  ).toHaveAttribute("aria-pressed", "true");
  expect(external).toEqual([]);
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByLabel("Access token")).toHaveValue("");
});

test("empty district has no misleading map", async ({ page }) => {
  await page.route("**/v1/district", (route) =>
    route.fulfill({ json: { ...district, locations: [], edges: [] } }),
  );
  await open(page);
  await expect(page.getByRole("status")).toHaveText(
    "No locations in this district.",
  );
  await expect(page.getByRole("table")).toHaveCount(0);
});

test("authentication and server errors allow retry", async ({ page }) => {
  let status = 401;
  await page.route("**/v1/district", (route) => route.fulfill({ status }));
  await open(page);
  await expect(page.getByRole("alert")).toContainText("Access denied");
  status = 503;
  await page.getByRole("button", { name: "Open console" }).click();
  await expect(page.getByRole("alert")).toContainText("Unable to load");
});
