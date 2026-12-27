import { test, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import type { District } from "../src/district";

const seed: District = JSON.parse(
  execFileSync(
    "python",
    [
      "-c",
      [
        "import json",
        "from apps.api.workflow import initialize",
        "from data.district import district",
        "d=district()",
        "initialize(d)",
        "print(json.dumps(dict(d,version=1)))",
      ].join(";"),
    ],
    { cwd: "../..", encoding: "utf8" },
  ),
);
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
async function setup(
  page: Page,
  d = structuredClone(seed),
  role = "coordinator",
) {
  await page.route("**/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const payload: Record<string, unknown> = {
      "/v1/me": { role },
      "/v1/district": d,
      "/v1/routes": {
        version: d.version,
        routes: [{ minutes: 18, edges: ["approach", "outbound", "short"] }],
        unresolved: [],
      },
      "/v1/access": { version: d.version, access: {}, paths: {}, layer: null },
      "/v1/audit": [],
      "/v1/events": { version: d.version, events: [] },
    };
    return path in payload
      ? route.fulfill({ json: payload[path] })
      : route.fulfill({ status: 403 });
  });
  await page.goto("/");
  await page.getByLabel("Access token").fill("local-fixture");
  await button(page, "Open console").click();
  await expect(button(page, "Operations")).toHaveAttribute(
    "aria-current",
    "page",
  );
}
test("the sample does not request a session or change the exercise", async ({
  page,
}) => {
  const requests: string[] = [];
  page.on("request", (req) => {
    if (req.url().includes("/v1/")) requests.push(req.url());
  });
  await page.goto("/");
  await page.getByRole("button", { name: /read-only sample/ }).click();
  for (let step = 0; step < 4; step++) await button(page, "Next step").click();
  await expect(page.getByText("Confirm the receipt")).toBeVisible();
  await button(page, "Return to sign in").click();
  await expect(page.getByLabel("Access token")).toHaveValue("");
  expect(requests).toEqual([]);
});

test("a lost response retains the original body across a later revision", async ({
  page,
}) => {
  const d = structuredClone(seed);
  await setup(page, d);
  const attempts: string[] = [];
  await page.route("**/v1/actions", (route) => {
    attempts.push(route.request().postData()!);
    if (attempts.length === 1) {
      d.version = 2;
      return route.abort();
    }
    return route.fulfill({ json: d });
  });
  await button(page, "Plan delivery").click();
  await expect(button(page, "Retry original")).toBeVisible();
  await button(page, "Refresh district").click();
  await expect(page.getByText("Rev 2", { exact: true })).toBeVisible();
  await expect(button(page, "Plan delivery")).toBeDisabled();
  await button(page, "Retry original").click();
  await expect(button(page, "Retry original")).toHaveCount(0);
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toBe(attempts[0]);
  expect(JSON.parse(attempts[1])).toMatchObject({
    version: 1,
    action: "plan",
    key: expect.any(String),
  });
});
test("dispatch stays disabled on mismatched revisions or offline refresh", async ({
  page,
}) => {
  await setup(page);
  await page.route("**/v1/routes?*", (r) =>
    r.fulfill({ json: { version: 2, routes: [], unresolved: [] } }),
  );
  await button(page, "Refresh district").click();
  await expect(page.getByText(/Revision changed/)).toBeVisible();
  await expect(button(page, "Plan delivery")).toBeDisabled();
  await page.route("**/v1/district", (r) => r.abort());
  await button(page, "Refresh district").click();
  await expect(page.getByRole("alert")).toContainText("saved snapshot");
  await expect(button(page, "Cancel delivery")).toBeDisabled();
  await expect(page.getByText("120", { exact: true }).first()).toBeVisible();
});
test("foreground reconnect pins the event window until the last page", async ({
  page,
}) => {
  const d = structuredClone(seed);
  await setup(page, d);
  const queries: string[] = [];
  await page.route("**/v1/events?*", (r) => {
    const { search } = new URL(r.request().url());
    queries.push(search);
    if (queries.length === 1)
      return r.fulfill({
        json: {
          version: 101,
          through: 102,
          next_after: 101,
          events: [{ new_holds: ["request-1"] }],
        },
      });
    d.version = 102;
    d.deliveries["request-1"].state = "held";
    return r.fulfill({
      json: { version: 102, through: 102, next_after: null, events: [] },
    });
  });
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect(page.getByText("Rev 102", { exact: true })).toBeVisible();
  await expect(page.getByRole("status")).toContainText("New hold · East hall");
  expect(queries.slice(0, 2)).toEqual([
    "?after=1&limit=100",
    "?after=101&limit=100&through=102",
  ]);
});
test("a phone can switch panes and select a destination without a map renderer", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 760 });
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      value: function (type: string, ...args: unknown[]) {
        return type.includes("webgl")
          ? null
          : Reflect.apply(original, this, [type, ...args]);
      },
    });
  });
  await setup(page);
  await page
    .getByRole("button", { name: /North clinic/ })
    .first()
    .click();
  await expect(
    page.getByRole("heading", { name: "North clinic" }),
  ).toBeVisible();
  await button(page, "Map").click();
  await expect(page.getByText("Map unavailable")).toBeVisible();
  await button(page, "Queue").click();
  await button(page, "Location directory").press("Enter");
  await expect(page.getByRole("table").locator("tr")).toHaveCount(8);
  await button(page, "East hall").press("Enter");
  await button(page, "Details").click();
  await expect(page.getByRole("heading", { name: "East hall" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    360,
  );
});
test("the atlas cannot replace Operations on sign-in, failure or late response", async ({
  page,
}) => {
  let calls = 0;
  await page.route("**/atlas-catalog", (r) => {
    calls++;
    return r.fulfill({ status: 404 });
  });
  await page.route("**/atlas-data/manifest.json", (r) =>
    r.fulfill({ json: { bounds: ["invalid"] } }),
  );
  await setup(page);
  await expect(button(page, "Plan delivery")).toBeEnabled();
  expect(calls).toBe(0);
  await button(page, "Atlas").click();
  await expect(page.getByRole("alert")).toContainText("could not load");
  await page.route("**/atlas-data/manifest.json", (r) =>
    r.fulfill({ status: 404 }),
  );
  await button(page, "Retry map").click();
  await expect(page.getByRole("alert")).toContainText(
    "No local atlas installed",
  );
  await button(page, "Operations").click();
  await expect(button(page, "Plan delivery")).toBeEnabled();
});
test("evidence queues keep role decisions separate and hide restricted actions", async ({
  page,
}) => {
  const d = structuredClone(seed);
  d.statuses.short = "closed";
  await setup(page, d, "authority");
  await expect(button(page, "Withdraw closure")).toBeDisabled();
  await expect(button(page, "Verify inspection")).toHaveCount(0);
  await page.getByLabel("Reason").fill("Exercise closure ended");
  await expect(button(page, "Withdraw closure")).toBeEnabled();
  await button(page, "Sign out").click();
  await setup(page, d, "inspector");
  await page.getByLabel("Reason").fill("Inspection");
  await expect(button(page, "Verify inspection")).toBeDisabled();
  await expect(button(page, "Withdraw closure")).toHaveCount(0);
  await page
    .getByRole("combobox", { name: "Segment" })
    .selectOption("approach");
  await page.getByLabel("Reason").fill("Inspection");
  await expect(button(page, "Verify inspection")).toBeEnabled();
  await expect(button(page, "Fleet")).toHaveCount(0);
});

test("the map preview responds at phone width with reduced motion", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 760 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await button(page, "Explore the map").click();
  await expect(page.getByText("34 min", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /North clinic/ }).click();
  await expect(page.getByText("14 min", { exact: true })).toBeVisible();
  await button(page, "Zoom in").click();
  await button(page, "Zoom out").click();
  await page.getByRole("button", { name: /North hall/ }).click();
  await expect(page.getByText("No verified route")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    360,
  );
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  await button(page, "Sign in").click();
  await expect(page.getByLabel("Access token")).toBeFocused();
});
