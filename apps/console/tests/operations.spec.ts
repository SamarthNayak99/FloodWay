import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";

const district = JSON.parse(
  execFileSync(
    "python",
    [
      "-c",
      [
        "import json",
        "from data.district import district",
        "from apps.api.workflow import initialize",
        "snapshot = district()",
        "initialize(snapshot)",
        "print(json.dumps(dict(snapshot, version=2)))",
      ].join("\n"),
    ],
    { cwd: "../..", encoding: "utf8" },
  ),
);

async function open(page: Page, snapshot = district) {
  await page.route("**/v1/district", (route) =>
    route.fulfill({ json: snapshot }),
  );
  await page.goto("/");
  await page.getByLabel("Access token").fill("local-fixture");
  await page.getByRole("button", { name: "Open console" }).click();
}

test("inspect a road and clear focus without losing the location directory", async ({
  page,
}) => {
  await page.route("**/v1/access", (route) =>
    route.fulfill({ json: { version: 2, layer: null, paths: {} } }),
  );
  await open(page);
  const picker = page.getByLabel("Inspect a road");
  await picker.selectOption("short");
  await expect(
    page.getByText("East ramp → East hall · Radar unavailable"),
  ).toBeVisible();
  await picker.selectOption("");
  await expect(
    page.getByText("East ramp → East hall · Radar unavailable"),
  ).toHaveCount(0);
  await expect(
    page.getByRole("table", { name: "District locations" }),
  ).toBeVisible();
});

test("triage demand, review route legs, flag shortfalls and cancel with confirmation", async ({
  page,
}) => {
  const data = structuredClone(district);
  data.reservations["request-2"] = { truck_id: "truck-2", kits: 43 };
  Object.assign(data.deliveries["request-2"], {
    state: "held",
    loaded: true,
    truck_id: "truck-2",
  });
  await page.route("**/v1/me", (route) =>
    route.fulfill({ json: { role: "coordinator" } }),
  );
  await page.route("**/v1/audit", (route) => route.fulfill({ json: [] }));
  await page.route("**/v1/routes?*", (route) =>
    route.fulfill({
      json: {
        version: data.version,
        routes: [{ edges: ["approach", "outbound", "short"], minutes: 18 }],
        unresolved: [],
      },
    }),
  );
  let commands = 0;
  await page.route("**/v1/actions", (route) => {
    expect(route.request().postDataJSON()).toMatchObject({
      action: "cancel",
      request_id: "request-1",
      version: 2,
    });
    commands++;
    data.version++;
    data.deliveries["request-1"].state = "cancelled";
    return route.fulfill({ json: data });
  });
  await open(page, data);
  await page.getByRole("button", { name: "Request desk" }).click();
  await page.getByLabel("Find a request").fill("north");
  await page.getByLabel("Delivery state").selectOption("held");
  await expect(page.getByText("1 of 3 · Highest priority first")).toBeVisible();
  await page.getByRole("button", { name: /North clinic/ }).click();
  await expect(
    page.getByRole("button", { name: "Cancel request" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await page.getByRole("button", { name: /East hall/ }).click();
  await page.getByLabel("Vehicle").selectOption("truck-2");
  await expect(page.getByText(/capacity is 20 kits short/)).toBeVisible();
  await expect(page.getByText(/Stock is 3 kits short/)).toBeVisible();
  await expect(page.getByText(/reserved for another request/)).toBeVisible();
  await page.getByText("18 min", { exact: true }).click();
  await expect(
    page.getByText(/West store → Canal fork · 2.00 km · 4 min/),
  ).toBeVisible();
  const cancel = page.getByRole("button", { name: "Cancel request" });
  page.once("dialog", (dialog) => dialog.dismiss());
  await cancel.click();
  expect(commands).toBe(0);
  page.once("dialog", (dialog) => dialog.accept());
  await cancel.click();
  await expect(page.getByRole("status")).toContainText("Delivery cancelled");
  expect(commands).toBe(1);
});

test("block incomplete reports and recover from failed fleet and history requests", async ({
  page,
}) => {
  let fleetFailed = false,
    historyFailed = false;
  await page.route("**/v1/access", (route) =>
    route.fulfill({
      json: { version: 2, paths: {}, layer: null, inspections: [], access: {} },
    }),
  );
  await page.route("**/v1/fleet", (route) => {
    if (!fleetFailed) {
      fleetFailed = true;
      return route.fulfill({ status: 503 });
    }
    return route.fulfill({
      json: { version: 2, status: "ready", assignments: [], unallocated: {} },
    });
  });
  await page.route("**/v1/replay/access?*", (route) => {
    if (!historyFailed) {
      historyFailed = true;
      return route.fulfill({ status: 503 });
    }
    const history = [1, 2].map((version) => ({
      version,
      clock: district.clock,
      from_depot: 180,
      to_depot: 0,
      from_hospital: 0,
      to_hospital: 90,
      received: version - 1,
      water_kits: version === 1 ? 120 : 40,
      layer_available: false,
    }));
    return route.fulfill({ json: { version: 2, simulated: true, history } });
  });
  await open(page);
  await page.getByRole("button", { name: "Analysis", exact: true }).click();
  const report = page.getByRole("button", { name: "Export exercise report" });
  await expect(page.getByText(/Fleet proposals unavailable/)).toBeVisible();
  await expect(report).toBeDisabled();
  await page.getByRole("button", { name: "Retry analysis" }).click();
  await expect(
    page.getByText(/Accessibility history unavailable/),
  ).toBeVisible();
  await expect(report).toBeDisabled();
  await page.getByRole("button", { name: "Retry history" }).click();
  await expect(page.getByText("Change from revision 1 to 2")).toBeVisible();
  await expect(page.getByText("-80", { exact: true })).toBeVisible();
  await expect(report).toBeEnabled();
});

test("summarize remaining demand, focus a hold and select the smallest eligible truck", async ({
  page,
}) => {
  const data = structuredClone(district);
  data.vehicles.reverse();
  data.deliveries["request-3"].state = "held";
  data.deliveries["request-2"].state = "partial";
  data.deliveries["request-2"].received = 10;
  await page.route("**/v1/me", (route) =>
    route.fulfill({ json: { role: "coordinator" } }),
  );
  await page.route("**/v1/audit", (route) => route.fulfill({ json: [] }));
  await page.route("**/v1/routes?*", (route) =>
    route.fulfill({ json: { version: 2, routes: [], unresolved: [] } }),
  );
  await open(page, data);
  await page.getByRole("button", { name: "Request desk" }).click();
  const total =
    data.requests.reduce(
      (sum: number, item: { kits: number }) => sum + item.kits,
      0,
    ) - 10;
  await expect(
    page.getByRole("group", { name: "Delivery backlog" }),
  ).toContainText(total + " kits");
  await page.getByRole("button", { name: /Review holds/ }).click();
  await expect(page.getByLabel("Delivery state")).toHaveValue("held");
  await expect(page.getByRole("status")).toContainText("Delivery held");
  await page.getByRole("button", { name: /Review partial deliveries/ }).click();
  await expect(page.getByRole("status")).toContainText("Delivery partial");
  await page.getByRole("button", { name: "Clear filters" }).click();
  await page.getByRole("button", { name: /East hall/ }).click();
  await expect(page.getByLabel("Vehicle")).toHaveValue("truck-1");
  await page.getByLabel("Vehicle").selectOption("truck-2");
  await expect(page.getByLabel("Vehicle")).toHaveValue("truck-2");
  await expect(
    page.getByText(/Vehicle capacity is 20 kits short/),
  ).toBeVisible();
});

test("compare fleet policies on the same revision and jump directly to an earlier access observation", async ({
  page,
}) => {
  await page.route("**/v1/access", (route) =>
    route.fulfill({
      json: { version: 2, access: {}, inspections: [], layer: null },
    }),
  );
  const plan = {
    version: 2,
    assignments: [],
    unallocated: {},
    status: "optimal",
    unmet_urgent_kits: 0,
    travel_minutes: 25,
  };
  await page.route("**/v1/fleet", (route) => route.fulfill({ json: plan }));
  let stale = true;
  await page.route("**/v1/fleet?baseline=true", (route) =>
    route.fulfill({
      json: {
        ...plan,
        version: stale ? 3 : 2,
        unmet_urgent_kits: 80,
        travel_minutes: 12,
      },
    }),
  );
  await page.route("**/v1/replay?version=1", (route) =>
    route.fulfill({ json: { ...district, version: 1 } }),
  );
  await page.route("**/v1/replay/access?*", (route) => {
    const version = Number(
      new URL(route.request().url()).searchParams.get("version"),
    );
    return route.fulfill({
      json: {
        version,
        simulated: true,
        history: [1, 2]
          .slice(0, version)
          .map((v) => ({
            version: v,
            clock: district.clock,
            from_depot: 130,
            to_depot: 0,
            from_hospital: 0,
            to_hospital: v * 50,
            received: 0,
            water_kits: 120,
            layer_available: false,
          })),
      },
    });
  });
  await open(page);
  await page.getByRole("button", { name: "Analysis", exact: true }).click();
  const compare = page.getByRole("button", {
    name: "Compare with nearest feasible",
  });
  await compare.click();
  await expect(page.getByRole("alert")).toContainText("district changed");
  stale = false;
  await compare.click();
  await expect(
    page.getByRole("table", { name: "Fleet strategy comparison" }),
  ).toContainText("80");
  await page
    .getByRole("button", { name: /Replay revision 1 · 50 people/ })
    .click();
  await expect(page.getByText(/Simulated revision 1 ·/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Replay revision 1 ·/ }),
  ).toHaveCount(0);
});
