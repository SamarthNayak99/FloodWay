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
    sameDriver: outbox(store, "a"),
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

test("overlapping flushes join by store and driver, including failed attempts", async () => {
  const { driver, sameDriver, other, close } = open(":memory:");
  const draft = {
    action: "receipt",
    key: "r",
    version: 1,
    kits: 20,
    request_id: "a",
  };
  driver.enqueue(draft);
  other.enqueue(draft);
  let attempts = 0;
  const first = driver.flush(async () => {
    attempts++;
    return 503;
  });
  assert.equal(
    sameDriver.flush(async () => assert.fail("duplicate upload")),
    first,
  );
  await Promise.all([
    assert.rejects(first, /paused/),
    other.flush(async () => 200),
  ]);
  assert.equal(other.pending().length, 0);
  assert.equal(driver.pending().length, 1);
  const success = sameDriver.flush(async () => {
    attempts++;
    return 200;
  });
  assert.equal(
    driver.flush(async () => assert.fail("duplicate retry")),
    success,
  );
  await success;
  assert.equal(attempts, 2);
  assert.equal(driver.pending().length, 0);
  close();
});

test("late snapshots cannot replace cached or displayed assignments", () => {
  const { driver, sameDriver, other, close } = open(":memory:");
  const sample = {
    simulated: true,
    version: 8,
    vehicles: [{ id: "truck-1" }],
    requests: [{ id: "a" }],
    deliveries: { a: { truck_id: "truck-1", state: "held" } },
  };
  const latest = driver.save(sample);
  const stale = { ...sample, version: 7, requests: [], deliveries: {} };
  assert.deepEqual(sameDriver.save(stale), latest);
  assert.deepEqual(driver.cached(), latest);
  assert.equal(other.save(stale).version, 7);
  assert.throws(() => driver.save({ ...sample, version: NaN }), /revision/);
  assert.equal(driver.save({ ...sample, version: 9 }).version, 9);
  close();
});

test("server rollback needs explicit reset and old drafts require review", async () => {
  const { driver, other, close } = open(":memory:");
  const snapshot = {
    simulated: true,
    version: 10,
    vehicles: [{ id: "truck-1" }],
    requests: [],
    deliveries: {},
  };
  driver.accept(snapshot);
  other.accept(snapshot);
  const draft = {
    action: "receipt",
    key: "offline",
    version: 10,
    kits: 80,
    request_id: "a",
  };
  driver.enqueue(draft);
  other.enqueue(draft);
  const restored = { ...snapshot, version: 3 };
  assert.throws(() => driver.accept(restored), /Older server revision/);
  assert.equal(driver.cached().version, 10);
  driver.resetAfterRestore();
  assert.equal(driver.cached(), undefined);
  assert.equal(driver.accept(restored).version, 3);
  assert.deepEqual(driver.pending(), [{ draft, status: "conflict" }]);
  await driver.flush(async () => assert.fail("no replay across restore"));
  assert.equal(other.cached().version, 10);
  assert.equal(other.pending()[0].status, "pending");
  close();
});

test("same-version drafts keep rejected receipt unchanged until manual review", async () => {
  const { driver, close } = open(":memory:");
  const warning = {
    action: "report",
    key: "warn",
    edge_id: "service",
    version: 9,
    reason: "Test flood",
    warning: true,
    captured_at: "2018-08-21T09:00:00Z",
  };
  const receipt = {
    action: "receipt",
    key: "original",
    request_id: "r",
    version: 9,
    kits: 80,
  };
  driver.enqueue(warning);
  driver.enqueue(receipt);
  assert.throws(
    () => driver.enqueue({ ...receipt, key: "duplicate" }),
    /already queued/,
  );
  const accepted = await driver.flush(async (draft) =>
    draft.action === "report" ? 200 : 409,
  );
  assert.deepEqual(accepted, [warning]);
  assert.deepEqual(driver.pending(), [{ draft: receipt, status: "conflict" }]);
  assert.throws(
    () => driver.enqueue({ ...receipt, key: "duplicate", version: 10 }),
    /already queued/,
  );
  driver.discard(receipt.key);
  const reviewed = { ...receipt, key: "reviewed", version: 10 };
  driver.enqueue(reviewed);
  assert.deepEqual(await driver.flush(async () => 200), [reviewed]);
  close();
});
test("driver cache stores names and directed roads without precise location data", () => {
  const { driver, other, close } = open(":memory:");
  driver.save({
    version: 1,
    simulated: true,
    vehicles: [{ id: "truck-1" }],
    requests: [],
    deliveries: {},
    locations: [{ name: "East hall", id: "shelter-1", lat: 9.43, lon: 76.45 }],
    edges: [
      {
        id: "short",
        source: "beyond",
        target: "shelter-1",
        path: [[76.45, 9.43]],
      },
    ],
    evidence: [{ reason: "Should not be cached" }],
  });
  const stored = driver.cached();
  assert.deepEqual(stored.locations, [{ name: "East hall", id: "shelter-1" }]);
  assert.deepEqual(stored.edges, [
    { id: "short", source: "beyond", target: "shelter-1" },
  ]);
  assert.equal(stored.evidence, undefined);
  assert.equal(other.cached(), undefined);
  close();
});
