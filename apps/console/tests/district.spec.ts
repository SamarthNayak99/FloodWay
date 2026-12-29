import { readFile } from "node:fs/promises";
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
  await page.route("**/v1/access", (route) => route.fulfill({ status: 503 }));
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

test("radar layer shows available cells and distinguishes warnings from road closures", async ({
  page,
}) => {
  await page.route("**/v1/district", (r) =>
    r.fulfill({
      json: {
        ...district,
        statuses: { short: "review", detour: "closed", rim: "verified" },
      },
    }),
  );
  await page.route("**/v1/access", (r) =>
    r.fulfill({
      json: {
        version: district.version,
        paths: {
          short: [
            [76.41, 9.43],
            [76.45, 9.43],
          ],
        },
        layer: {
          captured_at: "2018-08-21T00:00:00Z",
          available_at: district.clock,
          source: "Synthetic radar",
          cells: [
            {
              class: 1,
              geometry: {
                type: "Polygon",
                coordinates: [
                  [
                    [76.41, 9.42],
                    [76.44, 9.42],
                    [76.44, 9.44],
                    [76.41, 9.44],
                    [76.41, 9.42],
                  ],
                ],
              },
            },
          ],
          signals: [{ edge: "short", reason: "candidate water" }],
        },
      },
    }),
  );
  await open(page);
  await expect(page.getByRole("region", { name: "Study map" })).toHaveAttribute(
    "data-ready",
    "true",
    { timeout: 20000 },
  );
  await expect(page.getByText(/Synthetic radar/)).toBeVisible();
  await expect(page.getByText(/8 h old/)).toBeVisible();
  await expect(page.getByText(/Missing coverage/)).toBeVisible();
  await page.getByText("Road status and radar observations").click();
  await expect(
    page.getByText("short · review · candidate water"),
  ).toBeVisible();
  await expect(page.getByText(/detour · closed/)).toBeVisible();
  await expect(page.getByText(/rim · unknown/)).toBeVisible();
});
test("future radar remains hidden", async ({ page }) => {
  await page.route("**/v1/district", (r) => r.fulfill({ json: district }));
  await page.route("**/v1/access", (r) =>
    r.fulfill({
      json: {
        version: district.version,
        paths: {},
        layer: { available_at: "2018-08-22T00:00:00Z", source: "Future radar" },
      },
    }),
  );
  await open(page);
  await expect(
    page.getByText("No radar available at this exercise time."),
  ).toBeVisible();
  await expect(page.getByText(/Future radar/)).toHaveCount(0);
});

test("accessibility history follows the selected replay revision", async ({
  page,
}) => {
  await page.route("**/v1/district", (route) =>
    route.fulfill({ json: { ...district, version: 2 } }),
  );
  await page.route("**/v1/fleet", (route) =>
    route.fulfill({ json: { version: 2, assignments: [], unallocated: {} } }),
  );
  await page.route("**/v1/access", (route) =>
    route.fulfill({
      json: { version: 2, access: {}, inspections: [], layer: null },
    }),
  );
  await page.route("**/v1/replay?version=1", (route) =>
    route.fulfill({ json: { ...district, deliveries: {} } }),
  );
  await page.route("**/v1/replay/access?version=*", (route) => {
    const version = Number(
      new URL(route.request().url()).searchParams.get("version"),
    );
    const rows = Array.from({ length: version }, (_, i) => ({
      version: i + 1,
      clock: district.clock,
      from_depot: i ? 0 : 180,
      to_depot: 0,
      from_hospital: 0,
      to_hospital: 180,
      received: 0,
      water_kits: 120,
      layer_available: i > 0,
    }));
    return route.fulfill({ json: { simulated: true, version, history: rows } });
  });
  await open(page);
  await page.getByRole("button", { name: "Analysis", exact: true }).click();
  const table = page.getByRole("table", {
    name: "Simulated accessibility history",
  });
  await expect(table.locator("tbody tr")).toHaveCount(2);
  await expect(
    table.getByRole("cell", { name: "Available", exact: true }),
  ).toHaveCount(1);
  await page.getByRole("button", { name: "View revision" }).click();
  await expect(table.locator("tbody tr")).toHaveCount(1);
  await expect(
    table.getByRole("cell", { name: "Unavailable", exact: true }),
  ).toHaveCount(1);
  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export exercise report" }).click();
  const file = await pending;
  expect(file.suggestedFilename()).toBe("floodway-exercise-report.json");
  const raw = await readFile(await file.path(), "utf8");
  expect(raw).not.toContain("local-fixture");
  const report = JSON.parse(raw);
  expect(report).toMatchObject({
    simulated: true,
    current: { revision: 2, access: { version: 2 }, fleet: { version: 2 } },
    replay: { revision: 1, inventory: district.inventory },
    history: {
      version: 1,
      history: [{ version: 1, layer_available: false, from_depot: 180 }],
    },
  });
  expect(report.history.history).toHaveLength(1);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download history CSV" }).click();
  const csv = await download;
  expect(csv.suggestedFilename()).toBe("floodway-simulation-through-1.csv");
  const rows = (await readFile(await csv.path(), "utf8")).split("\r\n");
  expect(rows).toHaveLength(2);
  expect(rows[1]).toBe(
    "1," + new Date(district.clock).toISOString() + ",180,0,0,180,0,120,false",
  );
});

test("fleet badges and accessible positions follow the assigned truck", async ({
  page,
}) => {
  await page.route("**/v1/access", (route) => route.fulfill({ status: 503 }));
  await page.route("**/v1/district", (route) =>
    route.fulfill({
      json: {
        ...district,
        vehicles: [
          { ...district.vehicles[0], location: "fork" },
          district.vehicles[1],
        ],
      },
    }),
  );
  await open(page);
  const positions = page.getByRole("list", { name: "Fleet positions" });
  await expect(positions).toContainText("truck-1 · Canal fork");
  await expect(positions).toContainText("truck-2 · West store");
  const badge = page.getByRole("button", { name: "truck-1 at Canal fork" });
  await badge.click();
  await expect(
    page.getByRole("button", { name: "Locate Canal fork" }),
  ).toHaveAttribute("aria-pressed", "true");
});

test("warning history includes field and imported evidence without a radar layer", async ({
  page,
}) => {
  const report = {
    edge_id: "short",
    warning: true,
    observer: "driver",
    source: "field",
    captured_at: "2018-08-21T07:45:00Z",
    ingested_at: district.clock,
    reason: "Water at ramp",
  };
  const evidence = [
    report,
    {
      ...report,
      edge_id: "detour",
      observer: "analyst",
      source: "radar",
      captured_at: "2018-08-21T06:10:00Z",
      reason: "Imported candidate",
    },
    { ...report, reason: "Future report", ingested_at: "2018-08-22T09:00:00Z" },
    { ...report, reason: "Routine report", warning: false },
  ];
  await page.route("**/v1/district", (r) =>
    r.fulfill({ json: { ...district, evidence } }),
  );
  await page.route("**/v1/access", (r) =>
    r.fulfill({ json: { version: district.version, paths: {}, layer: null } }),
  );
  await open(page);
  const rows = page
    .getByRole("region", { name: "Warning history" })
    .getByRole("listitem");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("detour · radar · analyst");
  await expect(rows.nth(0)).toContainText("Imported candidate");
  await expect(rows.nth(0)).toContainText("1 h 50 min old");
  await expect(rows.nth(1)).toContainText("short · field · driver");
  await expect(rows.nth(1)).toContainText("Water at ramp");
  await expect(rows.nth(1)).toContainText(report.captured_at);
  await expect(rows.nth(1)).toContainText("15 min old");
});

test("switches atlas regions and rejects routes from a different data version", async ({
  page,
}) => {
  test.setTimeout(60000);
  const regions = [
    { id: "kuttanad", name: "Kuttanad", state: "Kerala" },
    { id: "guwahati", name: "Guwahati", state: "Assam" },
  ];
  const bounds: [number, number, number, number][] = [
    [76.36, 9.38, 76.46, 9.48],
    [91.68, 26.12, 91.77, 26.2],
  ];
  const anchor = ([west, south, east, north]: (typeof bounds)[number]) => [
    [west + 0.01, south + 0.01],
    [east - 0.01, north - 0.01],
  ];
  const image = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7ioAAAAASUVORK5CYII=",
    "base64",
  );
  await page.route("**/v1/district", (route) =>
    route.fulfill({ json: district }),
  );
  await page.route("**/atlas-catalog", (route) =>
    route.fulfill({ json: { regions } }),
  );
  let failOnce = true;
  await page.route("**/atlas-data/**", (route) => {
    const parts = new URL(route.request().url()).pathname.split("/");
    const index = regions.findIndex((item) => item.id === parts[2]);
    const [from, to] = anchor(bounds[index]);
    if (parts[3] === "manifest.json") {
      if (failOnce) {
        failOnce = false;
        return route.fulfill({ status: 503 });
      }
      return route.fulfill({
        json: {
          ...regions[index],
          bounds: bounds[index],
          dataset_version: "dataset-" + index,
          water: index === 0 ? {} : undefined,
          before: index === 0 ? { captured_at: "2018-07-28" } : undefined,
          after: index === 0 ? { captured_at: "2018-08-21" } : undefined,
          routing: true,
          optical: { date: "2025-03-06" },
          route: { from, to, length_m: 8700 },
        },
      });
    }
    if (
      ["optical.png", "water.png", "before.png", "after.png"].includes(parts[3])
    )
      return route.fulfill({ contentType: "image/png", body: image });
    return route.fulfill({ json: { type: "FeatureCollection", features: [] } });
  });
  let stale = false;
  await page.route("**/atlas-route?*", (route) => {
    const params = new URL(route.request().url()).searchParams;
    const region = params.get("region");
    const index = regions.findIndex((item) => item.id === region);
    expect(route.request().headers().authorization).toBe(
      "Bearer local-fixture",
    );
    expect(Number(params.get("start_lon"))).toBeGreaterThan(bounds[index][0]);
    expect(params.get("v")).toBe("dataset-" + index);
    if (index === 0) {
      expect(params.get("max_snap_m")).toBe("75");
      expect(params.get("max_distance_m")).toBe("12000");
      expect(params.get("include_evidence")).toBe("true");
    }
    return route.fulfill({
      json: {
        region,
        dataset_version: stale ? "old" : "dataset-" + index,
        verified: false,
        origin_offset_m: 0,
        destination_offset_m: 0,
        shortest: {
          coordinates: anchor(bounds[index]),
          distance_m: 8700,
          flood_m: index === 0 ? 120 : 0,
          prior_m: 0,
          unknown_m: index === 0 ? 4350 : 8700,
          segments:
            index === 0
              ? [
                  {
                    distance_m: 8700,
                    flood_m: 120,
                    prior_m: 0,
                    unknown_m: 4350,
                  },
                ]
              : undefined,
        },
        screened:
          index === 0
            ? {
                coordinates: anchor(bounds[index]),
                distance_m: 9700,
                flood_m: 0,
                prior_m: 0,
                unknown_m: 0,
              }
            : null,
      },
    });
  });

  await open(page);
  await page.getByRole("button", { name: "Retry map" }).click();
  await expect(page.getByRole("heading", { name: "Kuttanad" })).toBeVisible({
    timeout: 18000,
  });
  const map = page.getByRole("region", { name: "Kuttanad satellite map" });
  await expect(map).toHaveAttribute("data-ready", "true", { timeout: 18000 });
  const event = page.getByRole("button", { name: "Flood event" });
  const imagery = page.waitForResponse((r) => r.url().includes("after.png"));
  await event.click();
  expect((await imagery).ok()).toBeTruthy();
  await expect(event).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByRole("button", { name: "Calculate routes" }),
  ).toBeVisible();
  const pin = map.locator(".atlas-endpoint").first();
  const input = page.getByLabel("Start", { exact: true });
  const original = await input.inputValue();
  const position = await pin.boundingBox();
  if (!position) throw new Error("Missing start marker");
  await page.mouse.move(position.x + 15, position.y + 15);
  await page.mouse.down();
  await page.mouse.move(position.x + 45, position.y - 20, { steps: 8 });
  await page.mouse.up();
  await expect(input).not.toHaveValue(original);
  await expect(map.locator(".atlas-endpoint")).toHaveCount(2);
  await page.getByRole("button", { name: "Pick start" }).click();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Pick start" }),
  ).toHaveAttribute("aria-pressed", "false");
  await input.fill(original);
  await page.getByText("Route settings").click();
  await page.getByLabel(/Maximum snap/).fill("75");
  await page.getByLabel(/Maximum route/).fill("12");
  await page.getByRole("button", { name: "Calculate routes" }).click();
  await expect(
    page.getByRole("button", { name: "Shortest · 8.70 km" }),
  ).toBeVisible();

  await expect(page.getByText(/detour adds 1.00 km/)).toBeVisible();
  await expect(page.getByRole("progressbar")).toHaveAttribute("value", "50");
  await page.getByText("Highest water exposure").click();
  await page.getByRole("button", { name: /Segment 1/ }).click();
  await expect(page.getByRole("button", { name: /Segment 1/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByRole("button", { name: "Clear highlight" }).click();
  await expect(page.getByRole("button", { name: /Segment 1/ })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await page.getByRole("button", { name: "Fit route" }).click();
  const track = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download GPX" }).click();
  const xml = await readFile(await (await track).path(), "utf8");
  expect(xml).toContain("Unverified shortest track");
  expect(xml.match(/<trkpt /g)).toHaveLength(2);
  expect(xml).not.toContain("local-fixture");
  const start = page.getByLabel("Start", { exact: true });
  const end = page.getByLabel("Destination", { exact: true });
  const initial = await start.inputValue();
  const destination = await end.inputValue();
  await page.getByRole("button", { name: "Swap points" }).click();
  await expect(start).toHaveValue(destination);
  await expect(end).toHaveValue(initial);
  await expect(page.getByRole("button", { name: /Shortest/ })).toHaveCount(0);
  await page.getByLabel("Recent endpoints").selectOption("0");
  await expect(start).toHaveValue(initial);
  await start.fill("0, 0");
  await page.getByRole("button", { name: "Calculate routes" }).click();
  await expect(page.getByText(/inside the selected study area/)).toBeVisible();
  await page.getByLabel("Study area").selectOption("guwahati");
  await expect(page.getByRole("heading", { name: "Guwahati" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Shortest/ })).toHaveCount(0);
  stale = true;
  await page.getByRole("button", { name: "Calculate routes" }).click();
  await expect(page.getByText(/Map data changed/)).toBeVisible();
  stale = false;
  await page.getByRole("button", { name: "Calculate routes" }).click();
  await expect(page.getByText("Unavailable", { exact: true })).toHaveCount(2);
  await expect(
    page.getByText("Unknown radar coverage", { exact: true }),
  ).toBeVisible();
  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download GeoJSON" }).click();
  const file = await pending;
  expect(file.suggestedFilename()).toBe("floodway-guwahati-route.geojson");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  const raw = await readFile(await file.path(), "utf8");
  expect(raw).not.toContain("local-fixture");
  expect(JSON.parse(raw)).toMatchObject({
    geometry: { type: "LineString", coordinates: anchor(bounds[1]) },
    properties: {
      region: "guwahati",
      dataset_version: "dataset-1",
      verified: false,
      unknown_radar_m: 8700,
      potential_new_water_m: null,
    },
  });
});
