import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { District } from "../src/district";

test("two operators hold and replan a delivery, then audit one accepted receipt", async ({
  page,
  context,
  request,
}) => {
  test.setTimeout(120000);
  const tokens = JSON.parse(process.env.FLOODWAY_TOKENS!);
  const headers = (role: string) => ({
    Authorization: "Bearer " + tokens[role],
  });
  const errors: string[] = [];
  const button = (p: Page, name: string) =>
    p.getByRole("button", { name, exact: true });
  async function login(p: Page, role: string) {
    p.on("pageerror", (error) => errors.push(error.message));
    p.on("dialog", (dialog) => dialog.accept());
    await p.goto("/");
    await p.getByLabel("Access token").fill(tokens[role]);
    await button(p, "Open console").click();
    await expect(button(p, "Operations")).toHaveAttribute(
      "aria-current",
      "page",
    );
  }
  const revision = (p: Page, n: number) =>
    expect(p.getByText("Rev " + n, { exact: true })).toBeVisible({
      timeout: 15000,
    });
  const read = async (): Promise<District> =>
    (
      await request.get("/v1/district", { headers: headers("coordinator") })
    ).json();
  async function driver(action: string, version: number, fields: object = {}) {
    const data = {
      version,
      key: randomUUID(),
      action,
      request_id: "request-1",
      ...fields,
    };
    const send = () =>
      request.post("/v1/actions", { headers: headers("driver"), data });
    expect((await send()).status()).toBe(200);
    if (action === "receipt") expect((await send()).status()).toBe(200);
  }
  await login(page, "coordinator");
  await button(page, "Fleet").click();
  await expect(page.getByText(/80 fewer urgent kits/)).toBeVisible();
  await button(page, "Operations").click();
  const panel = page.getByRole("complementary", { name: "Decision panel" });
  await panel.getByRole("button", { name: /Alternative/ }).click();
  await expect(button(page, "Plan delivery")).toBeDisabled();
  await panel.getByRole("button", { name: /Recommended.*18 min/ }).click();
  await button(page, "Plan delivery").click();
  await button(page, "Approve plan").click();
  await revision(page, 3);
  await expect(page.getByText("3 kits short")).toBeVisible();
  expect((await read()).reservations["request-1"].kits).toBe(80);
  const analyst = await context.newPage();
  await login(analyst, "analyst");
  await expect(button(analyst, "Approve plan")).toHaveCount(0);
  await expect(button(analyst, "Import warning")).toHaveCount(0);
  await analyst.getByText("Advance exercise clock").click();
  await button(analyst, "Advance time").click();
  await revision(analyst, 4);
  expect((await read()).statuses.short).toBe("verified");
  await analyst
    .getByRole("combobox", { name: "Segment" })
    .selectOption("short");
  await button(analyst, "Import warning").click();
  await revision(analyst, 5);
  await analyst.close();
  await page.bringToFront();
  await revision(page, 5);
  await expect(panel.getByText("Held for road review")).toBeVisible();
  await expect(panel.getByText("34 min", { exact: true })).toBeVisible();
  await expect(panel.getByText("18 min", { exact: true })).toHaveCount(0);
  await button(page, "Replan delivery").click();
  await button(page, "Approve plan").click();
  await revision(page, 7);
  await driver("depart", 7);
  await driver("position", 8, { location: "shelter-1" });
  await driver("receipt", 9, { kits: 80 });
  await button(page, "Refresh district").click();
  await revision(page, 10);
  const d = await read();
  expect(d.inventory.water_kits).toBe(40);
  expect(d.reservations).toEqual({});
  expect(d.deliveries["request-1"].plans.map((p) => p.minutes)).toEqual([
    18, 34,
  ]);
  await panel.getByText(/Delivery timeline/).click();
  await expect(panel.getByText(/v10 · Receipt/)).toHaveCount(1);
  await button(page, "Review").click();
  const slider = page.getByRole("slider", { name: "Replay revision" });
  await slider.press("Home");
  for (let i = 0; i < 3; i++) await slider.press("ArrowRight");
  await expect(page.getByText("Road exceptions at v4")).toBeVisible();
  await expect(page.getByText("Short · Review")).toHaveCount(0);
  await slider.press("ArrowRight");
  await expect(page.getByText("Short · Review")).toBeVisible();
  await expect(page.getByRole("table").locator("tbody tr")).toHaveCount(5);
  const pending = page.waitForEvent("download");
  await button(page, "Export exercise report").click();
  const report = await readFile(await (await pending).path(), "utf8");
  for (const token of Object.values(tokens))
    expect(report).not.toContain(token);
  expect(JSON.parse(report)).toMatchObject({
    simulated: true,
    current: { revision: 10 },
    replay: { revision: 5 },
  });
  await button(page, "Return to current").click();
  await expect(page.getByText("Road exceptions at v10")).toBeVisible();
  await button(page, "Operations").click();
  await page.getByRole("button", { name: /New request/ }).click();
  await page
    .getByRole("dialog")
    .getByLabel("Destination")
    .selectOption("hospital");
  await page.getByLabel("Water kits").fill("35");
  await button(page, "Create request").click();
  await revision(page, 11);
  await button(page, "Cancel delivery").click();
  await revision(page, 12);
  expect(errors).toEqual([]);
});
