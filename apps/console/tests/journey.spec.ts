import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import type { District } from "../src/district";

const position = process.env.TEST_POSITION;
test("mid-trip closure at " + position, async ({ page, request }) => {
  test.setTimeout(120000);
  const tokens = JSON.parse(process.env.FLOODWAY_TOKENS!);
  const headers = (role: string) => ({
    Authorization: "Bearer " + tokens[role],
  });
  async function signIn(role: string) {
    await page.goto("/?classic=1");
    await page.getByLabel("Access token").fill(tokens[role]);
    await page.getByRole("button", { name: "Open console" }).click();
    await page.getByRole("button", { name: "Request desk" }).click();
  }
  async function read(): Promise<District> {
    const response = await request.get("/v1/district", {
      headers: headers("coordinator"),
    });
    expect(response.ok()).toBeTruthy();
    return response.json();
  }
  const rid = "request-1";
  const req = { request_id: rid };
  async function act(
    role: string,
    action: string,
    values: object,
    status = 200,
  ) {
    const data = {
      ...values,
      version: (await read()).version,
      key: randomUUID(),
      action,
    };
    const send = () =>
      request.post("/v1/actions", { headers: headers(role), data });
    expect((await send()).status()).toBe(status);
    if (action === "receipt" && status === 200)
      expect((await send()).status()).toBe(200);
  }
  const road = (role: string, action: string, edge_id: string) =>
    act(role, action, { edge_id, reason: "Training exercise" });
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const state = (value: string) =>
    expect(page.getByRole("status")).toContainText("Delivery " + value);
  const refresh = () => button("Refresh district").click();
  const plan = () => button("Plan delivery").click();
  const approve = () => button("Approve plan").click();
  await signIn("coordinator");
  await expect(page.getByText("18 min", { exact: true })).toBeVisible();
  await expect(page.getByText("34 min", { exact: true })).toBeVisible();
  await plan();
  await state("planned");
  await act("driver", "depart", req, 403);
  await signIn("driver");
  await expect(page.getByText(/driver · Revision/)).toBeVisible();
  await expect(button("Approve plan")).toHaveCount(0);
  await act("driver", "approve", req, 403);
  await act("analyst", "replay", { minutes: 60 });
  const screen = await request.post("/v1/screen/short", {
    headers: headers("analyst"),
    data: { version: (await read()).version, key: randomUUID() },
  });
  expect(screen.status()).toBe(200);
  await signIn("coordinator");
  await button("Analysis").click();
  const history = page.getByRole("table", {
    name: "Simulated accessibility history",
  });
  await expect(
    history.getByRole("cell", { name: "Available", exact: true }).last(),
  ).toBeVisible();
  await button("View revision").click();
  await expect(history.locator("tbody tr")).toHaveCount(1);
  await expect(
    history.getByRole("cell", { name: "Unavailable", exact: true }),
  ).toBeVisible();
  await button("Request desk").click();
  await state("held");
  await expect(page.getByText("34 min", { exact: true })).toBeVisible();
  await road("authority", "close", "detour");
  await road("coordinator", "report", "detour");
  await refresh();
  await expect(page.getByText(/No verified route/)).toBeVisible();
  await expect(page.getByText("detour · closed")).toBeVisible();
  await plan();
  await expect(page.getByText(/coordinator · plan · held/)).toBeVisible();
  await road("inspector", "verify", "short");
  await refresh();
  await expect(page.getByText("18 min", { exact: true })).toBeVisible();
  await plan();
  await approve();
  await state("approved");
  await act("driver", "depart", req);
  await act("driver", "position", { ...req, location: position });
  await road("authority", "close", "short");
  await refresh();
  await state("held");
  await expect(page.getByRole("status")).toContainText("80 reserved");
  await road("authority", "withdraw", "detour");
  await road("inspector", "verify", "detour");
  await refresh();
  if (position === "beyond") {
    await expect(
      page.getByText("No verified route from East ramp."),
    ).toBeVisible();
    await plan();
    await expect(page.getByText(/coordinator · plan · held/)).toHaveCount(2);
    await act("driver", "position", { ...req, location: "shelter-1" }, 409);
    await act("driver", "receipt", { ...req, kits: 80 }, 409);
    const d = await read();
    expect(d.reservations[rid].kits).toBe(80);
    expect(d.inventory.water_kits).toBe(120);
    return;
  }
  await expect(page.getByText("30 min", { exact: true })).toBeVisible();
  await plan();
  await approve();
  await state("approved");
  await act("driver", "depart", req);
  await act("driver", "position", { ...req, location: "shelter-1" });
  await act("driver", "receipt", { ...req, kits: 80 });
  await refresh();
  await state("received");
  await expect(page.getByText(/driver · receipt · received/)).toHaveCount(1);
  const d = await read();
  expect(d.inventory.water_kits).toBe(40);
  expect(d.reservations).toEqual({});
  expect(d.deliveries[rid].plans.map((p) => p.minutes)).toEqual([18, 18, 30]);
  await page.getByText("New request").click();
  await page.getByLabel("Destination").selectOption("hospital");
  await page.getByLabel("Water kits").fill("50");
  await button("Create request").click();
  await page.getByLabel("Vehicle").selectOption("truck-2");
  await plan();
  await approve();
  await expect(page.getByRole("alert")).toContainText("Action rejected");
  expect((await read()).inventory.water_kits).toBe(40);
});
