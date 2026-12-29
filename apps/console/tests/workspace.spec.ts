import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";

test("directory, snapshot refresh and browser history stay in sync", async ({
  page,
}) => {
  test.setTimeout(90000);
  const district = JSON.parse(
    execFileSync(
      "python",
      [
        "-c",
        "import json; from data.district import district; from apps.api.workflow import initialize; d=district(); initialize(d); print(json.dumps(d))",
      ],
      { cwd: "../..", encoding: "utf8" },
    ),
  );
  let version = 1;
  await page.route("**/v1/district", (route) =>
    route.fulfill({
      json: { ...district, version, inventory: { water_kits: 120 - version } },
    }),
  );
  await page.route("**/v1/access", (route) => route.fulfill({ status: 503 }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByLabel("Access token").fill("local-fixture");
  await page.getByRole("button", { name: "Open console" }).click();
  const search = page.getByLabel("Search locations");
  await search.fill("west store");
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await page.getByRole("table").getByRole("button").click();
  await expect(page.locator(".place-summary")).toContainText("West store");
  await expect(page.locator(".place-summary")).toContainText("truck-1");
  await search.fill("missing");
  await expect(page.getByText("No matching locations.")).toBeVisible();
  version = 2;
  await page.getByRole("button", { name: "Refresh overview" }).click();
  await expect(page.getByText("Loaded revision 2.")).toBeVisible();
  version = 1;
  await page.getByRole("button", { name: "Refresh overview" }).click();
  await expect(page.getByText(/older revision/)).toBeVisible();
  await expect(page.getByText("118", { exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.getByRole("button", { name: "Request desk" }).click();
  await expect(page).toHaveURL(/#desk$/);
  await page.goBack();
  await expect(
    page.getByRole("heading", { name: "District overview" }),
  ).toBeVisible();
  await page.goForward();
  await expect(
    page.getByRole("heading", { name: "Request desk" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByLabel("Access token")).toHaveValue("");
});
