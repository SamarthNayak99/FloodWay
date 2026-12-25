import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { outbox, locationAllowed } from "../queue.ts";

function open(path) {
  const db = new DatabaseSync(path);
  const store = {
    runSync: (q, ...args) => db.prepare(q).run(...args),
    getAllSync: (q, ...args) => db.prepare(q).all(...args),
  };
  return {
    driver: outbox(store, "a"),
    other: outbox(store, "b"),
    close: () => db.close(),
  };
}

test("restart after lost response retries the same business keys", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "field-"));
  t.after(() => rmSync(folder, { recursive: true }));
  const path = join(folder, "field.sqlite");
  const first = open(path);
  first.driver.save({
    simulated: true,
    version: 1,
    vehicles: [{ id: "truck-1" }],
    requests: [{ id: "a" }, { id: "b" }],
    deliveries: { a: { truck_id: "truck-1" }, b: { truck_id: "truck-2" } },
  });
  first.driver.enqueue({
    key: "road",
    version: 1,
    action: "report",
    edge_id: "short",
    warning: true,
    reason: "Flood",
  });
  first.driver.enqueue({
    key: "received",
    version: 1,
    action: "receipt",
    kits: 80,
    request_id: "a",
  });
  assert.throws(() =>
    first.driver.enqueue({ key: "invalid", action: "depart" }),
  );
  assert.equal(first.other.cached(), undefined);
  assert.deepEqual(first.other.pending(), []);
  const accepted = new Set();
  await assert.rejects(
    first.driver.flush(async (cmd) => {
      accepted.add(cmd.key);
      throw Error("Connection lost");
    }),
  );
  first.close();
  const { driver, close } = open(path);
  assert.deepEqual(driver.cached().requests, [{ id: "a" }]);
  await driver.flush(async (cmd) => {
    accepted.add(cmd.key);
    return 200;
  });
  await driver.flush(async () => assert.fail("unexpected retry"));
  assert.deepEqual([...accepted], ["road", "received"]);
  assert.deepEqual(driver.pending(), []);
  close();
});
test("stale drafts require review without automatic rebase", async () => {
  const { driver, close } = open(":memory:");
  driver.enqueue({
    key: "a",
    version: 4,
    action: "receipt",
    request_id: "r",
    kits: 20,
  });
  await driver.flush(async () => 409);
  await driver.flush(async () => assert.fail("unexpected retry"));
  assert.equal(driver.pending()[0].status, "conflict");
  assert.equal(driver.pending()[0].draft.version, 4);
  driver.discard("a");
  assert.equal(driver.pending().length, 0);
  close();
});
test("GPS denial leaves manual reporting available", async () => {
  assert.equal(await locationAllowed(async () => ({ granted: false })), false);
  assert.equal(
    await locationAllowed(async () => {
      throw Error();
    }),
    false,
  );
});

test("revocation clears offline assignments but preserves pending receipts", () => {
  const { driver, other, close } = open(":memory:");
  const sample = {
    simulated: true,
    version: 1,
    vehicles: [{ id: "truck-1" }],
    requests: [],
    deliveries: {},
  };
  driver.save(sample);
  other.save(sample);
  driver.enqueue({
    key: "receipt",
    action: "receipt",
    version: 1,
    kits: 80,
    request_id: "a",
  });
  driver.invalidate();
  assert.equal(driver.cached(), undefined);
  assert.equal(other.cached().version, 1);
  assert.equal(driver.pending()[0].draft.kits, 80);
  close();
});
